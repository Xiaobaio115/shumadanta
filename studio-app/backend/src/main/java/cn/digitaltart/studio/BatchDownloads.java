package cn.digitaltart.studio;

import static cn.digitaltart.studio.Catalog.*;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.text.Normalizer;
import java.time.LocalDateTime;
import java.util.*;
import java.util.zip.*;

/** A request owns one immutable database snapshot and one disposable, verified ZIP. */
final class BatchDownloads {
  private static final Set<String> TERMINAL = Set.of("SUCCEEDED", "FAILED", "CANCELLED");
  private final Database db;
  private final Store store;

  BatchDownloads(Database db, Store store) {
    this.db = db;
    this.store = store;
  }

  record Item(
      String photoId, String revisionId, String outputName, String state, String errorCode,
      String storageKey, String blobState, String sha256, long size) {}

  record Snapshot(String batchId, String createdAt, List<Item> items) {}

  record Archive(Path file, String filename) implements AutoCloseable {
    @Override
    public void close() throws IOException {
      Files.deleteIfExists(file);
    }
  }

  /** Called only at startup while Database owns the exclusive data-directory lock. */
  static void removeAbandonedArchives(Store store, Set<String> registered) {
    Path directory = store.resolve("tmp/batch-downloads");
    if (!Files.isDirectory(directory, LinkOption.NOFOLLOW_LINKS)) return;
    int removed = 0, failed = 0;
    // A UUID-named, unregistered regular file in this private directory is disposable.
    // Never recurse, follow links, or delete unknown/user-owned files or registered blobs.
    try (DirectoryStream<Path> entries = Files.newDirectoryStream(directory)) {
      for (Path file : entries) {
        String name = file.getFileName().toString();
        if (!name.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.zip")
            || !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) continue;
        String key = "tmp/batch-downloads/" + name;
        if (registered.contains(key)) continue;
        try {
          if (Files.deleteIfExists(store.resolve(key))) removed++;
        } catch (IOException | ApiException e) {
          // A locked leftover must not prevent editing or recovery of other downloads.
          failed++;
        }
      }
    } catch (IOException e) {
      failed++;
    }
    if (removed > 0 || failed > 0)
      org.slf4j.LoggerFactory.getLogger(BatchDownloads.class)
          .warn("Download archive recovery: removed={}, deferred={}", removed, failed);
  }

  Archive prepare(String id) {
    return prepare(snapshot(id));
  }

  Snapshot snapshot(String id) {
    // Database.read holds the same monitor as transactions, including retry's job-pointer update.
    return db.read(
        () -> {
          Map<String, Object> batch = db.required("SELECT * FROM export_batch WHERE id=?", id);
          List<Map<String, Object>> rows = db.query(
              "SELECT e.photo_id,e.revision_id,e.output_name,j.state,j.error_code,"
                  + "b.storage_key,b.state AS blob_state,b.sha256,b.byte_size"
                  + " FROM export_item e JOIN job j ON j.id=e.job_id"
                  + " LEFT JOIN artifact a ON a.job_id=j.id AND a.role='EXPORT' AND j.type='EXPORT'"
                  + " LEFT JOIN file_blob b ON b.id=a.blob_id"
                  + " WHERE e.batch_id=? ORDER BY e.output_name,e.id", id);
          if (rows.stream().anyMatch(r -> !TERMINAL.contains(s(r, "state"))))
            throw new ApiException(409, "BATCH_NOT_READY", "批次仍有未完成任务，请稍后下载");
          if (rows.stream().noneMatch(
              r -> "SUCCEEDED".equals(r.get("state")) && r.get("storage_key") != null))
            throw new ApiException(409, "NO_SUCCESSFUL_EXPORTS", "批次没有成功的导出产物");
          Set<String> names = new HashSet<>(Set.of("manifest.json"));
          List<Item> items = new ArrayList<>();
          for (Map<String, Object> row : rows) {
            String state = s(row, "state");
            String error = s(row, "error_code");
            if (!"SUCCEEDED".equals(state) && (error == null || !error.matches("[A-Z0-9_]{1,80}")))
              error = state.equals("CANCELLED") ? "CANCELLED" : "EXPORT_FAILED";
            items.add(new Item(
                s(row, "photo_id"), s(row, "revision_id"), uniqueName(s(row, "output_name"), names),
                state, error, s(row, "storage_key"), s(row, "blob_state"), s(row, "sha256"),
                row.get("byte_size") == null ? 0 : ((Number) row.get("byte_size")).longValue()));
          }
          return new Snapshot(s(batch, "id"), s(batch, "created_at"), List.copyOf(items));
        });
  }

  Archive prepare(Snapshot snapshot) {
    Path temporary = null;
    boolean complete = false;
    try {
      String key = "tmp/batch-downloads/" + Json.id() + ".zip";
      store.prepare(key);
      temporary = store.resolve(key);
      List<Object> manifestItems = new ArrayList<>();
      try (ZipOutputStream zip = new ZipOutputStream(
          new BufferedOutputStream(Files.newOutputStream(temporary, StandardOpenOption.CREATE_NEW)),
          StandardCharsets.UTF_8)) {
        byte[] buffer = new byte[65536];
        for (Item item : snapshot.items()) {
          Map<String, Object> entry = map(
              "photoId", item.photoId(), "revisionId", item.revisionId(),
              "outputName", item.outputName(), "state", item.state());
          if ("SUCCEEDED".equals(item.state())) {
            if (item.storageKey() == null || !"READY".equals(item.blobState())) throw missing();
            Path source = store.resolve(item.storageKey());
            if (!Files.isRegularFile(source, LinkOption.NOFOLLOW_LINKS)) throw missing();
            MessageDigest digest = sha256();
            long size = 0;
            putEntry(zip, item.outputName());
            // Open only the snapshotted artifact; never consult current photo/retry state here.
            try (InputStream in = Files.newInputStream(source, LinkOption.NOFOLLOW_LINKS)) {
              int read;
              while ((read = in.read(buffer)) != -1) {
                zip.write(buffer, 0, read);
                digest.update(buffer, 0, read);
                size += read;
              }
            } catch (NoSuchFileException e) {
              throw missing();
            }
            zip.closeEntry();
            String hash = HexFormat.of().formatHex(digest.digest());
            if (size != item.size() || !hash.equals(item.sha256()))
              throw new ApiException(410, "ARTIFACT_INTEGRITY_FAILED", "导出产物已改变，请重新生成");
            entry.put("sha256", hash);
            entry.put("size", size);
          } else {
            entry.put("errorCode", item.errorCode());
          }
          manifestItems.add(entry);
        }
        putEntry(zip, "manifest.json");
        zip.write(Json.str(map(
            "schemaVersion", 1, "batchId", snapshot.batchId(), "createdAt", snapshot.createdAt(),
            "items", manifestItems)).getBytes(StandardCharsets.UTF_8));
        zip.closeEntry();
      }
      complete = true;
      return new Archive(temporary, "digitaltart-export-" + snapshot.batchId() + ".zip");
    } catch (IOException e) {
      throw new ApiException(500, "STORAGE_ERROR", "无法准备批次下载，请检查本机存储");
    } finally {
      if (!complete && temporary != null) {
        try {
          Files.deleteIfExists(temporary);
        } catch (IOException e) {
          org.slf4j.LoggerFactory.getLogger(BatchDownloads.class)
              .warn("Could not remove incomplete batch download");
        }
      }
    }
  }

  private static ApiException missing() {
    return new ApiException(410, "ARTIFACT_MISSING", "导出产物缺失，请重新生成");
  }

  private static MessageDigest sha256() {
    try {
      return MessageDigest.getInstance("SHA-256");
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }

  private static void putEntry(ZipOutputStream zip, String name) throws IOException {
    ZipEntry entry = new ZipEntry(name);
    // Avoid request-time metadata: unchanged snapshots yield identical archives.
    entry.setTimeLocal(LocalDateTime.of(2000, 1, 1, 0, 0));
    zip.putNextEntry(entry);
  }

  private static String uniqueName(String raw, Set<String> used) {
    String name = Normalizer.normalize(raw == null ? "export" : raw, Normalizer.Form.NFKC)
        .replace('\\', '/');
    name = name.substring(name.lastIndexOf('/') + 1)
        .replaceAll("[\\p{Cntrl}\\p{Cf}<>:\"/\\\\|?*]", "_")
        .replaceAll("^[. ]+|[. ]+$", "");
    if (name.isBlank()) name = "export";
    String device = name.split("\\.", 2)[0].strip().toUpperCase(Locale.ROOT);
    if (device.matches("CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\\$|CONOUT\\$")) name = "_" + name;
    int dot = name.lastIndexOf('.');
    String extension = dot > 0 && name.length() - dot <= 12 ? name.substring(dot) : "";
    String stem = extension.isEmpty() ? name : name.substring(0, dot);
    for (int n = 1; ; n++) {
      String suffix = (n == 1 ? "" : "-" + n) + extension;
      String candidate = utf8Prefix(stem, 160 - suffix.getBytes(StandardCharsets.UTF_8).length) + suffix;
      if (used.add(candidate.toLowerCase(Locale.ROOT))) return candidate;
    }
  }

  private static String utf8Prefix(String value, int maxBytes) {
    int end = 0, bytes = 0;
    while (end < value.length()) {
      int codePoint = value.codePointAt(end);
      int width = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
      if (bytes + width > maxBytes) break;
      bytes += width;
      end += Character.charCount(codePoint);
    }
    return value.substring(0, end).replaceAll("[. ]+$", "");
  }
}

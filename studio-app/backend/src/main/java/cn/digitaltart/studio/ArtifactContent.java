package cn.digitaltart.studio;

import java.io.*;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.*;
import java.util.*;

/** Validate an immutable, registered artifact before publishing image/download headers. */
final class ArtifactContent {
  private ArtifactContent() {}

  static Path verifiedPath(Database db, Store store, Map<String, Object> blob) {
    String state = Catalog.s(blob, "state");
    if ("QUARANTINED".equals(state)) throw integrityFailure();
    if (!"READY".equals(state)) throw missing();
    Path file = store.resolve(Catalog.s(blob, "storage_key"));
    long expectedSize = ((Number) blob.get("byte_size")).longValue();
    try {
      BasicFileAttributes attributes = Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
      if (!attributes.isRegularFile()) return markMissing(db, blob);
      if (attributes.size() != expectedSize) throw integrityFailure();
      MessageDigest digest = sha256();
      long size = 0;
      // Bound memory independently of the original image/export size; never decode here.
      try (InputStream input = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
        byte[] buffer = new byte[65536];
        int read;
        while ((read = input.read(buffer)) != -1) {
          size += read;
          if (size > expectedSize) throw integrityFailure();
          digest.update(buffer, 0, read);
        }
      }
      if (size != expectedSize || !HexFormat.of().formatHex(digest.digest()).equals(blob.get("sha256")))
        throw integrityFailure();
      return file;
    } catch (NoSuchFileException e) {
      return markMissing(db, blob);
    } catch (IOException e) {
      // A transient read/permission error is not proof the file has disappeared.
      throw new ApiException(500, "STORAGE_ERROR", "无法读取图片文件，请检查本机存储后重试", true);
    }
  }

  private static Path markMissing(Database db, Map<String, Object> blob) {
    db.execute("UPDATE file_blob SET state='MISSING' WHERE id=? AND state='READY'", blob.get("id"));
    throw missing();
  }

  private static ApiException missing() {
    return new ApiException(410, "ARTIFACT_MISSING", "产物文件缺失或不可用，请重新生成");
  }

  private static ApiException integrityFailure() {
    return new ApiException(410, "ARTIFACT_INTEGRITY_FAILED", "图片文件已改变或被隔离，请重新生成");
  }

  private static MessageDigest sha256() {
    try { return MessageDigest.getInstance("SHA-256"); }
    catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
  }
}

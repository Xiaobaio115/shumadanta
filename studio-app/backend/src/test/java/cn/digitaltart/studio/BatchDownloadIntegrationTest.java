package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.ArgumentMatchers.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import jakarta.servlet.ServletOutputStream;
import jakarta.servlet.WriteListener;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.*;
import org.mockito.MockedStatic;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.*;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class BatchDownloadIntegrationTest {
  @TempDir Path temp;
  Database db;
  Store store;
  Catalog catalog;
  Jobs jobs;
  LocalSecurity security;
  MockMvc mvc;
  String project;
  final Map<String, byte[]> originals = new HashMap<>();
  static final String HOST = "127.0.0.1:8080";
  static final String TOKEN = "batch-test-worker-secret-token";

  @BeforeEach
  void setup() throws Exception {
    store = new Store(temp.toString());
    db = new Database(store);
    Recipe recipes = new Recipe();
    catalog = new Catalog(db, store, recipes);
    jobs = new Jobs(db, catalog, store, recipes);
    jobs.register(Json.read("{\"workerId\":\"zip-worker\",\"capabilities\":[\"INGEST\",\"EXPORT\"]}"));
    security = new LocalSecurity(TOKEN);
    mvc = MockMvcBuilders.standaloneSetup(new ApiController(catalog, jobs, security, db, store))
        .setControllerAdvice(new Errors()).addFilters(security).build();
    project = tree(catalog.createProject(Json.obj().put("name", "R1 ZIP tests"))).path("id").asText();
  }

  @AfterEach
  void close() throws Exception {
    if (db != null) db.close();
  }

  JsonNode tree(Object value) {
    return Json.M.valueToTree(value);
  }

  JsonNode claim() {
    return tree(jobs.claim(Json.obj().put("workerId", "zip-worker")));
  }

  ObjectNode credentials(JsonNode claim) {
    return Json.obj().put("attemptId", claim.path("attemptId").asText())
        .put("leaseToken", claim.path("leaseToken").asText());
  }

  byte[] image(String format, int seed) throws Exception {
    BufferedImage image = new BufferedImage(12, 8,
        format.equals("PNG") ? BufferedImage.TYPE_INT_ARGB : BufferedImage.TYPE_INT_RGB);
    for (int x = 0; x < 12; x++)
      for (int y = 0; y < 8; y++) image.setRGB(x, y, 0xff000000 | ((seed + x * 173 + y * 91) & 0xffffff));
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    assertTrue(ImageIO.write(image, format, bytes));
    return bytes.toByteArray();
  }

  void complete(JsonNode claim) throws Exception {
    String type = claim.path("job").path("type").asText();
    String format = type.equals("EXPORT")
        ? claim.path("job").path("request").path("options").path("format").asText() : "PNG";
    String jobId = claim.path("job").path("id").asText();
    byte[] bytes = image(format, jobId.hashCode());
    ArrayNode outputs = Json.M.createArrayNode();
    for (String role : type.equals("INGEST") ? List.of("THUMBNAIL", "PROXY") : List.of("EXPORT")) {
      String key = claim.path("outputPrefix").asText() + role + (format.equals("PNG") ? ".png" : ".jpg");
      store.prepare(key);
      Files.write(store.resolve(key), bytes);
      outputs.add(Json.obj().put("role", role).put("tempKey", key)
          .put("sha256", Json.hash(bytes)).put("size", bytes.length)
          .put("mime", format.equals("PNG") ? "image/png" : "image/jpeg")
          .put("width", 12).put("height", 8));
    }
    ObjectNode metrics = Json.obj().put("privateToken", TOKEN).put("privatePath", temp.toString());
    if (type.equals("INGEST")) metrics.set("metadata", Json.obj()
        .put("width", 12).put("height", 8).put("orientation", 1).put("isRaw", false).put("format", "PNG"));
    ObjectNode body = credentials(claim);
    body.set("outputs", outputs);
    body.set("metrics", metrics);
    jobs.complete(jobId, body);
    if (type.equals("EXPORT")) originals.put(claim.path("job").path("photoId").asText(), bytes);
  }

  JsonNode batch(int count, String format) throws Exception {
    ArrayNode items = Json.M.createArrayNode();
    for (int i = 0; i < count; i++) {
      JsonNode imported = tree(catalog.imports(project,
          List.of(new MockMultipartFile("files", "同名照片.png", "image/png", image("PNG", i))),
          null, Json.id()));
      complete(claim());
      JsonNode photo = tree(catalog.photo(imported.path("photoIds").get(0).asText()));
      items.add(Json.obj().put("photoId", photo.path("id").asText())
          .put("revisionId", photo.path("currentRevisionId").asText()));
    }
    ObjectNode request = Json.obj().put("projectId", project);
    request.set("items", items);
    request.set("options", Json.obj().put("format", format));
    return tree(catalog.exportBatch(request, Json.id()));
  }

  void fail(JsonNode claim) {
    ObjectNode failure = credentials(claim).put("errorCode", "ENCODE_FAILED").put("retryable", false);
    failure.set("metrics", Json.obj().put("token", TOKEN).put("stackTrace", "private-stack")
        .put("path", temp.toString()));
    jobs.fail(claim.path("job").path("id").asText(), failure);
  }

  String url(JsonNode batch) {
    return "/api/v1/export-batches/" + batch.path("id").asText() + "/download";
  }

  MvcResult download(JsonNode batch) throws Exception {
    return mvc.perform(get(url(batch)).header("Host", HOST))
        .andExpect(status().isOk()).andExpect(content().contentType("application/zip"))
        .andExpect(header().string("Cache-Control", "private, no-store"))
        .andExpect(header().string("Content-Disposition",
            "attachment; filename=\"digitaltart-export-" + batch.path("id").asText() + ".zip\""))
        .andReturn();
  }

  Map<String, byte[]> unzip(byte[] archive) throws Exception {
    Map<String, byte[]> entries = new LinkedHashMap<>();
    Path extracted = Files.createTempDirectory(temp, "unzipped-");
    try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive), StandardCharsets.UTF_8)) {
      ZipEntry entry;
      while ((entry = zip.getNextEntry()) != null) {
        assertFalse(entry.isDirectory());
        assertNull(entry.getComment());
        String name = entry.getName();
        assertFalse(name.matches(".*[\\\\/:<>\"|?*\\p{Cntrl}\\p{Cf}].*"), name);
        assertFalse(name.endsWith(".") || name.endsWith(" ") || name.startsWith("."), name);
        assertTrue(name.getBytes(StandardCharsets.UTF_8).length <= 160, name);
        assertFalse(name.split("\\.", 2)[0].matches("(?i)CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]"));
        Path file = extracted.resolve(name).normalize();
        assertEquals(extracted, file.getParent());
        Files.copy(zip, file);
        assertNull(entries.put(name, Files.readAllBytes(file)), "Duplicate ZIP entry");
        zip.closeEntry();
      }
    }
    assertEquals(entries.size(), entries.keySet().stream().map(n -> n.toLowerCase(Locale.ROOT)).distinct().count());
    assertTrue(entries.containsKey("manifest.json"));
    return entries;
  }

  JsonNode verify(byte[] bytes, JsonNode expectedBatch) throws Exception {
    Map<String, byte[]> entries = unzip(bytes);
    JsonNode manifest = Json.M.readTree(entries.get("manifest.json"));
    assertEquals(Set.of("schemaVersion", "batchId", "createdAt", "items"), fields(manifest));
    assertEquals(1, manifest.path("schemaVersion").asInt());
    assertEquals(expectedBatch.path("id"), manifest.path("batchId"));
    assertEquals(expectedBatch.path("createdAt"), manifest.path("createdAt"));
    assertEquals(expectedBatch.path("items").size(), manifest.path("items").size());
    Map<String, JsonNode> expectedItems = new HashMap<>();
    expectedBatch.path("items").forEach(i -> expectedItems.put(i.path("photoId").asText(), i));
    Set<String> names = new HashSet<>(Set.of("manifest.json"));
    int successful = 0;
    for (JsonNode item : manifest.path("items")) {
      JsonNode expected = expectedItems.get(item.path("photoId").asText());
      assertNotNull(expected);
      assertEquals(expected.path("revisionId"), item.path("revisionId"));
      assertEquals(expected.path("state"), item.path("state"));
      String name = item.path("outputName").asText();
      assertTrue(names.add(name.toLowerCase(Locale.ROOT)));
      if (item.path("state").asText().equals("SUCCEEDED")) {
        successful++;
        assertEquals(Set.of("photoId", "revisionId", "outputName", "state", "sha256", "size"), fields(item));
        byte[] original = originals.get(item.path("photoId").asText());
        assertArrayEquals(original, entries.get(name));
        assertEquals(Json.hash(entries.get(name)), item.path("sha256").asText());
        assertEquals(entries.get(name).length, item.path("size").asLong());
      } else {
        assertEquals(Set.of("photoId", "revisionId", "outputName", "state", "errorCode"), fields(item));
        assertFalse(entries.containsKey(name));
        assertTrue(item.path("errorCode").asText().matches("[A-Z0-9_]{1,80}"));
      }
    }
    assertEquals(successful + 1, entries.size());
    String manifestText = new String(entries.get("manifest.json"), StandardCharsets.UTF_8);
    for (String secret : List.of(TOKEN, "storageKey", "storage_key", "leaseToken", "stackTrace", "private-stack",
        temp.toString(), temp.toString().replace('\\', '/'))) assertFalse(manifestText.contains(secret), secret);
    return manifest;
  }

  Set<String> fields(JsonNode node) {
    Set<String> names = new HashSet<>();
    node.fieldNames().forEachRemaining(names::add);
    return names;
  }

  void noTemporaryZip() throws Exception {
    Path directory = store.resolve("tmp/batch-downloads");
    if (Files.exists(directory)) try (var files = Files.list(directory)) { assertEquals(0, files.count()); }
  }

  void notReady(JsonNode batch) throws Exception {
    mvc.perform(get(url(batch)).header("Host", HOST)).andExpect(status().isConflict())
        .andExpect(jsonPath("$.error.code").value("BATCH_NOT_READY"))
        .andExpect(jsonPath("$.requestId").isNotEmpty());
    noTemporaryZip();
  }

  @Test
  void everyNonterminalStateReturnsBatchNotReadyBeforeAnyZip() throws Exception {
    JsonNode batch = batch(2, "PNG");
    complete(claim());
    notReady(batch); // QUEUED, even with an already successful export.
    JsonNode pending = claim();
    String job = pending.path("job").path("id").asText();
    assertEquals("RUNNING", tree(jobs.job(job)).path("state").asText());
    notReady(batch);
    jobs.cancel(job);
    assertEquals("CANCEL_REQUESTED", tree(jobs.job(job)).path("state").asText());
    notReady(batch);
    jobs.cancelled(job, credentials(pending));
    jobs.retry(job);
    JsonNode retried = claim();
    String retryJob = retried.path("job").path("id").asText();
    jobs.fail(retryJob, credentials(retried).put("errorCode", "ENCODE_FAILED").put("retryable", true));
    assertEquals("RETRY_WAIT", tree(jobs.job(retryJob)).path("state").asText());
    notReady(batch);
  }

  @Test
  void allFailedOrCancelledAndUnknownBatchReturnContractErrors() throws Exception {
    JsonNode batch = batch(2, "PNG");
    fail(claim());
    fail(claim());
    mvc.perform(get(url(batch)).header("Host", HOST)).andExpect(status().isConflict())
        .andExpect(jsonPath("$.error.code").value("NO_SUCCESSFUL_EXPORTS"));
    JsonNode cancelled = batch(2, "PNG");
    for (JsonNode item : cancelled.path("items")) jobs.cancel(item.path("jobId").asText());
    mvc.perform(get(url(cancelled)).header("Host", HOST)).andExpect(status().isConflict())
        .andExpect(jsonPath("$.error.code").value("NO_SUCCESSFUL_EXPORTS"));
    mvc.perform(get("/api/v1/export-batches/" + Json.id() + "/download").header("Host", HOST))
        .andExpect(status().isNotFound()).andExpect(jsonPath("$.error.code").value("NOT_FOUND"));
    noTemporaryZip();
  }

  @Test
  void partialFailureDownloadsOnlyOriginalSuccessAndCompleteManifest() throws Exception {
    JsonNode batch = batch(3, "PNG");
    complete(claim());
    fail(claim());
    JsonNode last = claim();
    jobs.cancel(last.path("job").path("id").asText());
    jobs.cancelled(last.path("job").path("id").asText(), credentials(last));
    JsonNode expected = tree(catalog.batch(batch.path("id").asText()));
    MvcResult result = download(batch);
    byte[] bytes = result.getResponse().getContentAsByteArray();
    assertEquals(bytes.length, Long.parseLong(result.getResponse().getHeader("Content-Length")));
    JsonNode manifest = verify(bytes, expected);
    Set<String> states = new HashSet<>();
    manifest.path("items").forEach(i -> states.add(i.path("state").asText()));
    assertEquals(Set.of("SUCCEEDED", "FAILED", "CANCELLED"), states);
    assertArrayEquals(bytes, download(batch).getResponse().getContentAsByteArray());
    noTemporaryZip();
  }

  @Test
  void jpegExportsRetainExactOriginalBytesAndSameSourceNamesRemainUnique() throws Exception {
    JsonNode batch = batch(2, "JPEG");
    complete(claim());
    complete(claim());
    JsonNode manifest = verify(download(batch).getResponse().getContentAsByteArray(),
        tree(catalog.batch(batch.path("id").asText())));
    for (JsonNode item : manifest.path("items")) assertTrue(item.path("outputName").asText().endsWith(".jpg"));
    noTemporaryZip();
  }

  @Test
  void unsafeNamesCollisionsReservedManifestAndUnicodeAreSafeOnExtraction() throws Exception {
    List<String> names = List.of("../same.png", "..\\same.png", "SAME.PNG", "same-2.png",
        "manifest.json", "MANIFEST.JSON", "C:\\Users\\" + TOKEN + "\\original.png",
        "/private/" + TOKEN + "/other.png", "CON.png", "LPT1.png", "..", "... ",
        "a:b<>\"|?*\r\n.png", "中文照片.png", "x\u202Egpj.png", "ｓａｍｅ.png",
        "长😀".repeat(60) + "甲.png", "长😀".repeat(60) + "乙.png", "NUL. .png", "failed/manifest.json");
    JsonNode batch = batch(names.size(), "PNG");
    int index = 0;
    for (JsonNode item : batch.path("items")) {
      db.execute("UPDATE export_item SET output_name=? WHERE id=?", names.get(index++), item.path("id").asText());
    }
    for (int i = 0; i < names.size(); i++) {
      JsonNode claim = claim();
      if (i == names.size() - 1) fail(claim); else complete(claim);
    }
    verify(download(batch).getResponse().getContentAsByteArray(), tree(catalog.batch(batch.path("id").asText())));
    noTemporaryZip();
  }

  @Test
  void snapshotSurvivesRetryRenameAndRevisionChangesWhileNextRequestSeesRetry() throws Exception {
    JsonNode batch = batch(2, "PNG");
    complete(claim());
    JsonNode failed = claim();
    fail(failed);
    String id = batch.path("id").asText();
    JsonNode expected = tree(catalog.batch(id));
    byte[] before = download(batch).getResponse().getContentAsByteArray();
    BatchDownloads downloads = new BatchDownloads(db, store);
    BatchDownloads.Snapshot snapshot = downloads.snapshot(id);
    jobs.retry(failed.path("job").path("id").asText());
    JsonNode first = expected.path("items").get(0);
    String photoId = first.path("photoId").asText();
    JsonNode photo = tree(catalog.photo(photoId));
    ObjectNode recipe = (ObjectNode) photo.path("currentRevision").path("recipe").deepCopy();
    ((ObjectNode) recipe.path("colorNodes").get(0).path("params")).put("exposureEv", 1);
    ObjectNode revision = Json.obj().put("parentId", photo.path("currentRevisionId").asText()).put("label", "after snapshot");
    revision.set("recipe", recipe);
    catalog.saveRevision(photoId, revision, photo.path("version").asText());
    db.execute("UPDATE export_item SET output_name='renamed-after-snapshot.png' WHERE id=?", first.path("id").asText());
    Path archiveFile;
    try (BatchDownloads.Archive archive = downloads.prepare(snapshot)) {
      archiveFile = archive.file();
      byte[] saved = Files.readAllBytes(archive.file());
      assertArrayEquals(before, saved);
      verify(saved, expected);
    }
    assertFalse(Files.exists(archiveFile));
    mvc.perform(get(url(batch)).header("Host", HOST)).andExpect(status().isConflict())
        .andExpect(jsonPath("$.error.code").value("BATCH_NOT_READY"));
    complete(claim());
    verify(download(batch).getResponse().getContentAsByteArray(), tree(catalog.batch(id)));
    noTemporaryZip();
  }

  Path exportFile(JsonNode batch) {
    Map<String, Object> blob = db.required("SELECT b.storage_key FROM export_item e"
        + " JOIN artifact a ON a.job_id=e.job_id AND a.role='EXPORT'"
        + " JOIN file_blob b ON b.id=a.blob_id WHERE e.batch_id=?", batch.path("id").asText());
    return store.resolve(Catalog.s(blob, "storage_key"));
  }

  @Test
  void missingArtifactReturnsJsonBeforeStreamingAndRemovesTemporaryArchive() throws Exception {
    JsonNode batch = batch(1, "PNG");
    complete(claim());
    Files.delete(exportFile(batch));
    mvc.perform(get(url(batch)).header("Host", HOST)).andExpect(status().isGone())
        .andExpect(jsonPath("$.error.code").value("ARTIFACT_MISSING"))
        .andExpect(header().doesNotExist("Content-Disposition"));
    noTemporaryZip();
  }

  @Test
  void changedArtifactIsRejectedByHashEvenWhenLengthIsUnchanged() throws Exception {
    JsonNode batch = batch(1, "PNG");
    complete(claim());
    Path file = exportFile(batch);
    byte[] changed = Files.readAllBytes(file);
    changed[changed.length / 2] ^= 1;
    Files.write(file, changed);
    mvc.perform(get(url(batch)).header("Host", HOST)).andExpect(status().isGone())
        .andExpect(jsonPath("$.error.code").value("ARTIFACT_INTEGRITY_FAILED"))
        .andExpect(header().doesNotExist("Content-Disposition"));
    noTemporaryZip();
  }

  @Test
  void nativeGetKeepsLocalHostOriginFetchAndWriteNonceBoundaries() throws Exception {
    JsonNode batch = batch(1, "PNG");
    complete(claim());
    download(batch); // Native anchor needs no nonce or worker token.
    mvc.perform(get(url(batch)).header("Host", HOST).header("Origin", "http://127.0.0.1:5173"))
        .andExpect(status().isOk()).andExpect(header().string("Access-Control-Allow-Origin", "http://127.0.0.1:5173"));
    mvc.perform(get(url(batch)).header("Host", "evil.example:8080"))
        .andExpect(status().isForbidden()).andExpect(jsonPath("$.error.code").value("HOST_REJECTED"));
    mvc.perform(get(url(batch)).header("Host", HOST).header("Origin", "https://evil.example"))
        .andExpect(status().isForbidden()).andExpect(jsonPath("$.error.code").value("ORIGIN_REJECTED"));
    mvc.perform(get(url(batch)).header("Host", HOST).header("Sec-Fetch-Site", "cross-site"))
        .andExpect(status().isForbidden()).andExpect(jsonPath("$.error.code").value("ORIGIN_REJECTED"));
    mvc.perform(post(url(batch)).header("Host", HOST))
        .andExpect(status().isForbidden()).andExpect(jsonPath("$.error.code").value("NONCE_REQUIRED"));
    String encoded = url(batch).replace("/download", "/%64ownload");
    mvc.perform(get(encoded).header("Host", HOST).with(r -> { r.setRequestURI(encoded); return r; }))
        .andExpect(status().isBadRequest()).andExpect(jsonPath("$.error.code").value("INVALID_PATH"));
    noTemporaryZip();
  }

  @Test
  void disconnectedDownloadStillDeletesPreparedZip() throws Exception {
    JsonNode batch = batch(1, "PNG");
    complete(claim());
    MockHttpServletResponse disconnected = new MockHttpServletResponse() {
      @Override
      public ServletOutputStream getOutputStream() {
        return new ServletOutputStream() {
          @Override public boolean isReady() { return true; }
          @Override public void setWriteListener(WriteListener listener) {}
          @Override public void write(int value) throws IOException { throw new IOException("test disconnect"); }
        };
      }
    };
    ApiController controller = new ApiController(catalog, jobs, security, db, store);
    assertThrows(IOException.class, () -> controller.downloadBatch(batch.path("id").asText(), disconnected));
    noTemporaryZip();
  }

  @Test
  void storageTraversalAndUnsafeErrorDetailsNeverReachArchive() throws Exception {
    JsonNode batch = batch(2, "PNG");
    complete(claim());
    JsonNode failed = claim();
    fail(failed);
    db.execute("UPDATE job SET error_code=?,error_detail_json=? WHERE id=?", temp + "/" + TOKEN,
        Json.str(Map.of("path", temp.toString(), "token", TOKEN, "stackTrace", "private-stack")),
        failed.path("job").path("id").asText());
    JsonNode manifest = verify(download(batch).getResponse().getContentAsByteArray(),
        tree(catalog.batch(batch.path("id").asText())));
    for (JsonNode item : manifest.path("items"))
      if (item.path("state").asText().equals("FAILED")) assertEquals("EXPORT_FAILED", item.path("errorCode").asText());
    db.execute("UPDATE file_blob SET storage_key='../outside.png' WHERE id IN"
        + " (SELECT a.blob_id FROM artifact a JOIN export_item e ON e.job_id=a.job_id"
        + " WHERE e.batch_id=? AND a.role='EXPORT')", batch.path("id").asText());
    mvc.perform(get(url(batch)).header("Host", HOST)).andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"))
        .andExpect(header().doesNotExist("Content-Disposition"));
    noTemporaryZip();
  }

  @Test
  void startupRemovesOwnedArchivesButPreservesSourcesRegisteredBlobsAndUnknownFiles() throws Exception {
    JsonNode batch = batch(1, "PNG");
    complete(claim());
    byte[] source = Files.readAllBytes(exportFile(batch));
    BatchDownloads downloads = new BatchDownloads(db, store);
    BatchDownloads.Archive abandoned = downloads.prepare(batch.path("id").asText());
    byte[] expectedZip = Files.readAllBytes(abandoned.file());
    String partial = "tmp/batch-downloads/" + Json.id() + ".zip";
    Files.write(store.resolve(partial), Arrays.copyOf(expectedZip, 20));
    String registered = "tmp/batch-downloads/" + Json.id() + ".zip";
    Files.writeString(store.resolve(registered), "registered-keep");
    db.execute("INSERT INTO file_blob(id,storage_key,sha256,byte_size,kind,mime_type,state,created_at)"
        + " VALUES(?,?,?,15,'ORIGINAL','image/png','READY','now')",
        Json.id(), registered, store.hash(store.resolve(registered)));
    List<String> preserve = List.of("tmp/batch-downloads/user-backup.zip",
        "tmp/batch-downloads/README.txt", "tmp/batch-downloads/" + Json.id() + ".zip/child",
        "tmp/batch-downloads/nested/" + Json.id() + ".zip", "tmp/running/attempt/export.png.part");
    for (String key : preserve) { store.prepare(key); Files.writeString(store.resolve(key), key); }
    var before = downloads.snapshot(batch.path("id").asText());
    db.close();
    db = new Database(store);
    Recipe recipes = new Recipe();
    catalog = new Catalog(db, store, recipes);
    jobs = new Jobs(db, catalog, store, recipes);
    assertFalse(Files.exists(abandoned.file()));
    assertFalse(Files.exists(store.resolve(partial)));
    assertEquals("registered-keep", Files.readString(store.resolve(registered)));
    for (String key : preserve) assertEquals(key, Files.readString(store.resolve(key)));
    assertArrayEquals(source, Files.readAllBytes(exportFile(batch)));
    downloads = new BatchDownloads(db, store);
    assertEquals(before, downloads.snapshot(batch.path("id").asText()));
    try (var fresh = downloads.prepare(batch.path("id").asText())) {
      assertArrayEquals(expectedZip, Files.readAllBytes(fresh.file()));
    }
    StorageRecovery.reconcile(db, store); // Recovery is idempotent.
    assertEquals("registered-keep", Files.readString(store.resolve(registered)));
  }

  @Test
  void unavailableTemporaryDirectoryFailsBeforeZipHeadersAndRecoversWithoutReexport() throws Exception {
    JsonNode batch = batch(1, "PNG");
    complete(claim());
    byte[] source = Files.readAllBytes(exportFile(batch));
    Path blocked = store.resolve("tmp/batch-downloads");
    Files.createDirectories(blocked.getParent());
    Files.writeString(blocked, "blocked-directory-fixture");
    mvc.perform(get(url(batch)).header("Host", HOST)).andExpect(status().isInternalServerError())
        .andExpect(jsonPath("$.error.code").value("STORAGE_ERROR"))
        .andExpect(header().doesNotExist("Content-Disposition"));
    assertEquals("blocked-directory-fixture", Files.readString(blocked));
    assertArrayEquals(source, Files.readAllBytes(exportFile(batch)));
    Files.delete(blocked);
    verify(download(batch).getResponse().getContentAsByteArray(), tree(catalog.batch(batch.path("id").asText())));
    noTemporaryZip();
  }

  @ParameterizedTest
  @ValueSource(ints = {0, 80})
  void diskWriteFailureRemovesPartialZipAndRetryRetainsPublishedBytes(int failAfter) throws Exception {
    JsonNode batch = batch(1, "PNG");
    complete(claim());
    byte[] source = Files.readAllBytes(exportFile(batch));
    var before = new BatchDownloads(db, store).snapshot(batch.path("id").asText());
    List<Path> created = new ArrayList<>();
    int[] written = {0};
    // Deterministic write faults at the file I/O boundary, without filling the host's disk.
    try (MockedStatic<Files> io = mockStatic(Files.class, CALLS_REAL_METHODS)) {
      io.when(() -> Files.newOutputStream(any(Path.class), eq(StandardOpenOption.CREATE_NEW)))
          .thenAnswer(call -> {
            Path target = call.getArgument(0);
            OutputStream delegate = (OutputStream) call.callRealMethod();
            created.add(target);
            return new FilterOutputStream(delegate) {
              @Override public void write(byte[] bytes, int offset, int length) throws IOException {
                int accepted = Math.min(length, Math.max(0, failAfter - written[0]));
                out.write(bytes, offset, accepted);
                written[0] += accepted;
                if (accepted < length) throw new FileSystemException(target.toString(), null,
                    "No space left on device PRIVATE_STORAGE_DETAIL");
              }
              @Override public void write(int value) throws IOException {
                write(new byte[] {(byte) value}, 0, 1);
              }
            };
          });
      String error = mvc.perform(get(url(batch)).header("Host", HOST))
          .andExpect(status().isInternalServerError())
          .andExpect(jsonPath("$.error.code").value("STORAGE_ERROR"))
          .andExpect(header().doesNotExist("Content-Disposition"))
          .andReturn().getResponse().getContentAsString();
      assertFalse(error.contains("PRIVATE_STORAGE_DETAIL"));
      assertFalse(error.contains(temp.toString()));
    }
    assertEquals(1, created.size());
    assertEquals(failAfter, written[0]);
    assertFalse(Files.exists(created.get(0)));
    assertEquals(before, new BatchDownloads(db, store).snapshot(batch.path("id").asText()));
    assertArrayEquals(source, Files.readAllBytes(exportFile(batch)));
    verify(download(batch).getResponse().getContentAsByteArray(), tree(catalog.batch(batch.path("id").asText())));
    noTemporaryZip();
  }

  @Test
  void lockedArchiveIsDeferredWhileOtherAbandonedArchivesAreRemoved() throws Exception {
    String locked = "tmp/batch-downloads/" + Json.id() + ".zip";
    String removable = "tmp/batch-downloads/" + Json.id() + ".zip";
    store.prepare(locked);
    Path lockedPath = store.resolve(locked);
    Files.writeString(lockedPath, "locked");
    Files.writeString(store.resolve(removable), "remove");
    try (MockedStatic<Files> io = mockStatic(Files.class, CALLS_REAL_METHODS)) {
      io.when(() -> Files.deleteIfExists(any(Path.class))).thenAnswer(call -> {
        if (lockedPath.equals(call.getArgument(0))) throw new AccessDeniedException("test locked");
        return call.callRealMethod();
      });
      assertDoesNotThrow(() -> StorageRecovery.reconcile(db, store));
    }
    assertEquals("locked", Files.readString(lockedPath));
    assertFalse(Files.exists(store.resolve(removable)));
    StorageRecovery.reconcile(db, store);
    assertFalse(Files.exists(lockedPath));
  }
}

package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockMultipartFile;

class BackendIntegrationTest {
  @TempDir Path temp;
  Store store;
  Database db;
  Recipe recipes;
  Catalog catalog;
  Jobs jobs;

  @BeforeEach
  void setUp() throws Exception {
    store = new Store(temp.toString());
    db = new Database(store);
    recipes = new Recipe();
    catalog = new Catalog(db, store, recipes);
    jobs = new Jobs(db, catalog, store, recipes);
    jobs.register(
        Json.read(
            "{\"workerId\":\"test-worker\",\"capabilities\":[\"INGEST\",\"PREVIEW\",\"EXPORT\"]}"));
  }

  @AfterEach
  void close() throws Exception {
    if (db != null) db.close();
  }

  JsonNode tree(Object o) {
    return Json.M.valueToTree(o);
  }

  byte[] png() throws Exception {
    BufferedImage image = new BufferedImage(12, 8, BufferedImage.TYPE_INT_ARGB);
    for (int x = 0; x < 12; x++) for (int y = 0; y < 8; y++) image.setRGB(x, y, 0x8050a0d0);
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    ImageIO.write(image, "png", out);
    return out.toByteArray();
  }

  JsonNode claim() {
    return tree(jobs.claim(Json.obj().put("workerId", "test-worker")));
  }

  ObjectNode credentials(JsonNode claim) {
    return Json.obj()
        .put("attemptId", claim.path("attemptId").asText())
        .put("leaseToken", claim.path("leaseToken").asText());
  }

  JsonNode importPhoto() throws Exception {
    String project =
        tree(catalog.createProject(Json.obj().put("name", "测试项目"))).path("id").asText();
    return tree(
        catalog.imports(
            project,
            List.of(new MockMultipartFile("files", "portrait.png", "image/png", png())),
            "测试导入",
            Json.id()));
  }

  ObjectNode completion(JsonNode claim) throws Exception {
    ObjectNode body = credentials(claim);
    ArrayNode outputs = Json.M.createArrayNode();
    String type = claim.path("job").path("type").asText();
    for (String role : type.equals("INGEST") ? List.of("THUMBNAIL", "PROXY") : List.of(type)) {
      String key = claim.path("outputPrefix").asText() + role + ".png";
      store.prepare(key);
      Files.write(store.resolve(key), png());
      outputs.add(
          Json.obj()
              .put("role", role)
              .put("tempKey", key)
              .put("sha256", store.hash(store.resolve(key)))
              .put("size", Files.size(store.resolve(key)))
              .put("mime", "image/png")
              .put("width", 12)
              .put("height", 8));
    }
    body.set("outputs", outputs);
    ObjectNode metrics = Json.obj();
    if (type.equals("INGEST"))
      metrics.set(
          "metadata",
          Json.obj()
              .put("width", 12)
              .put("height", 8)
              .put("orientation", 1)
              .put("isRaw", false)
              .put("format", "PNG"));
    body.set("metrics", metrics);
    return body;
  }

  JsonNode readyPhoto() throws Exception {
    JsonNode imported = importPhoto(), c = claim();
    jobs.complete(c.path("job").path("id").asText(), completion(c));
    return tree(catalog.photo(imported.path("photoIds").get(0).asText()));
  }

  @Test
  void historyBranchesOptimisticLockDraftAndExportSnapshot() throws Exception {
    JsonNode photo = readyPhoto();
    String id = photo.path("id").asText(), initial = photo.path("currentRevisionId").asText();
    int v = photo.path("version").asInt();
    ObjectNode recipe = (ObjectNode) photo.path("currentRevision").path("recipe").deepCopy();
    ((ObjectNode) recipe.path("colorNodes").get(0).path("params")).put("exposureEv", 1.0);
    ObjectNode save = Json.obj().put("parentId", initial).put("label", "曝光+1");
    save.set("recipe", recipe);
    JsonNode saved = tree(catalog.saveRevision(id, save, "\"" + v + "\""));
    String branchB = saved.path("revision").path("id").asText();
    assertThrows(ApiException.class, () -> catalog.saveRevision(id, save, "" + v));
    ObjectNode request = Json.obj().put("projectId", photo.path("projectId").asText());
    request.set(
        "items",
        Json.M.createArrayNode().add(Json.obj().put("photoId", id).put("revisionId", branchB)));
    request.set("options", Json.obj().put("format", "PNG"));
    JsonNode batch = tree(catalog.exportBatch(request, "fixed"));
    String exportJob = batch.path("items").get(0).path("jobId").asText();
    JsonNode undone =
        tree(catalog.moveRevision(
                id,
                Json.obj().put("revisionId", initial),
                "" + saved.path("photo").path("version").asInt()))
            .path("photo");
    ((ObjectNode) recipe.path("colorNodes").get(0).path("params")).put("exposureEv", -1.0);
    save.set("recipe", recipe);
    JsonNode branchC = tree(catalog.saveRevision(id, save, "" + undone.path("version").asInt()));
    assertEquals(initial, branchC.path("revision").path("parentId").asText());
    assertEquals(3, tree(catalog.revisions(id)).path("items").size());
    assertEquals(branchB, tree(jobs.job(exportJob)).path("revisionId").asText());
    assertEquals(
        1,
        tree(jobs.job(exportJob))
            .path("request")
            .path("recipe")
            .path("colorNodes")
            .get(0)
            .path("params")
            .path("exposureEv")
            .asInt());
    JsonNode current = branchC.path("photo");
    ObjectNode draft =
        Json.obj()
            .put("basisRevisionId", current.path("currentRevisionId").asText())
            .put("draftHash", "draft-client");
    draft.set("recipe", recipe);
    JsonNode preview = tree(catalog.preview(id, draft, "" + current.path("version").asInt(), true));
    assertEquals("draft-client", preview.path("draftHash").asText());
    assertEquals(3, tree(catalog.revisions(id)).path("items").size());
    assertTrue(tree(jobs.job(preview.path("jobId").asText())).path("request").has("recipe"));
    int version = current.path("version").asInt();
    catalog.organize(id, Json.obj().put("favorite", true).put("rating", 5), "0");
    assertEquals(version, tree(catalog.photo(id)).path("version").asInt());
    assertThrows(ApiException.class, () -> catalog.organize(id, Json.obj().put("rating", 1), "0"));
    db.validate();
  }

  @Test
  void cancelWinsAndExpiredAttemptCannotCommit() throws Exception {
    JsonNode imported = importPhoto(), c = claim();
    String job = c.path("job").path("id").asText();
    assertTrue(claim().isNull());
    ObjectNode complete = completion(c);
    jobs.cancel(job);
    ApiException cancelled = assertThrows(ApiException.class, () -> jobs.complete(job, complete));
    assertEquals("CANCEL_REQUESTED", cancelled.code);
    jobs.cancelled(job, credentials(c));
    assertEquals("CANCELLED", jobs.job(job).get("state"));
    assertEquals(
        "FAILED", catalog.photo(imported.path("photoIds").get(0).asText()).get("importState"));
    JsonNode retry = tree(jobs.retry(job)), newClaim = claim();
    String newJob = retry.path("id").asText();
    db.execute(
        "UPDATE job SET lease_until=? WHERE id=?",
        Instant.now().minusSeconds(1).toString(),
        newJob);
    jobs.recoverExpired();
    assertEquals("RETRY_WAIT", jobs.job(newJob).get("state"));
    ApiException expired =
        assertThrows(ApiException.class, () -> jobs.complete(newJob, completion(newClaim)));
    assertEquals("STALE_ATTEMPT", expired.code);
    db.execute("UPDATE job SET not_before=NULL WHERE id=?", newJob);
    JsonNode c2 = claim();
    assertNotEquals(newClaim.path("attemptId"), c2.path("attemptId"));
    jobs.complete(newJob, completion(c2));
    assertEquals("SUCCEEDED", jobs.job(newJob).get("state"));
    assertEquals(
        1, tree(catalog.revisions(imported.path("photoIds").get(0).asText())).path("items").size());
  }

  @Test
  void completionIdempotencyAndContentValidation() throws Exception {
    importPhoto();
    JsonNode c = claim();
    String id = c.path("job").path("id").asText();
    ObjectNode body = completion(c);
    ObjectNode bad = body.deepCopy();
    ((ObjectNode) bad.path("outputs").get(0)).put("width", 900);
    assertThrows(ApiException.class, () -> jobs.complete(id, bad));
    JsonNode first = tree(jobs.complete(id, body));
    JsonNode second = tree(jobs.complete(id, body));
    assertEquals(first.path("artifacts"), second.path("artifacts"));
    assertEquals(2, first.path("artifacts").size());
    String artifact = first.path("artifacts").get(0).path("id").asText();
    assertNotNull(db.one("SELECT id FROM artifact WHERE id=?", artifact));
    ((ObjectNode) body.path("outputs").get(0)).put("sha256", "0".repeat(64));
    assertThrows(ApiException.class, () -> jobs.complete(id, body));
    assertEquals("SUCCEEDED", tree(jobs.cancel(id)).path("state").asText());
  }

  @Test
  void pathTraversalRecipeAndCrossPhotoRejected() throws Exception {
    for (String key :
        List.of("../outside", "/absolute", "C:/Windows/file", "tmp/../bad", "tmp\\bad"))
      assertThrows(ApiException.class, () -> store.resolve(key));
    ObjectNode r = recipes.defaults("p", "0".repeat(64), 1);
    r.put("unknown", true);
    assertThrows(ApiException.class, () -> recipes.normalize(r, "p", "0".repeat(64), 1));
    r.remove("unknown");
    ((ObjectNode) r.path("detail")).put("denoise", 0.1);
    assertEquals(0.1, recipes.normalize(r, "p", "0".repeat(64), 1).at("/detail/denoise").asDouble());
    ((ObjectNode) r.path("detail")).put("denoise", 1.1);
    assertThrows(ApiException.class, () -> recipes.normalize(r, "p", "0".repeat(64), 1));
    JsonNode p1 = readyPhoto(), p2 = readyPhoto();
    assertThrows(
        ApiException.class,
        () ->
            catalog.moveRevision(
                p1.path("id").asText(),
                Json.obj().put("revisionId", p2.path("currentRevisionId").asText()),
                p1.path("version").asText()));
  }

  @Test
  void retriesStopAtThreeAndCancelledLeaseNeverRetries() throws Exception {
    importPhoto();
    for (int attempt = 1; attempt <= 3; attempt++) {
      JsonNode c = claim();
      String id = c.path("job").path("id").asText();
      ObjectNode body = credentials(c).put("errorCode", "TEMPORARY_FAILURE").put("retryable", true);
      jobs.fail(id, body);
      assertEquals(attempt == 3 ? "FAILED" : "RETRY_WAIT", jobs.job(id).get("state"));
      db.execute("UPDATE job SET not_before=NULL WHERE id=?", id);
    }
    assertTrue(claim().isNull());
    importPhoto();
    JsonNode c = claim();
    String id = c.path("job").path("id").asText();
    jobs.cancel(id);
    db.execute(
        "UPDATE job SET lease_until=? WHERE id=?", Instant.now().minusSeconds(1).toString(), id);
    jobs.recoverExpired();
    assertEquals("CANCELLED", jobs.job(id).get("state"));
  }

  @Test
  void exportsRejectWrongRequestedFormatAndFramingDimensions() throws Exception {
    JsonNode photo = readyPhoto();
    String id = photo.path("id").asText();
    ObjectNode recipe = (ObjectNode) photo.path("currentRevision").path("recipe").deepCopy();
    ((ObjectNode) recipe.path("framing").path("crop")).put("width", 0.5);
    ObjectNode save = Json.obj().put("parentId", photo.path("currentRevisionId").asText());
    save.set("recipe", recipe);
    JsonNode saved = tree(catalog.saveRevision(id, save, photo.path("version").asText()));
    for (String format : List.of("PNG", "JPEG")) {
      ObjectNode batch = Json.obj().put("projectId", photo.path("projectId").asText());
      batch
          .putArray("items")
          .add(
              Json.obj()
                  .put("photoId", id)
                  .put("revisionId", saved.path("revision").path("id").asText()));
      batch.putObject("options").put("format", format);
      catalog.exportBatch(batch, Json.id());
      JsonNode task = claim();
      String job = task.path("job").path("id").asText();
      ObjectNode completion = completion(task);
      assertThrows(ApiException.class, () -> jobs.complete(job, completion));
      ObjectNode output = (ObjectNode) completion.path("outputs").get(0);
      Path file = store.resolve(output.path("tempKey").asText());
      BufferedImage cropped = new BufferedImage(6, 8, BufferedImage.TYPE_INT_RGB);
      ImageIO.write(cropped, "png", file.toFile());
      output.put("width", 6).put("sha256", store.hash(file)).put("size", Files.size(file));
      if (format.equals("JPEG")) {
        assertThrows(ApiException.class, () -> jobs.complete(job, completion));
        ImageIO.write(cropped, "jpeg", file.toFile());
        output
            .put("mime", "image/jpeg")
            .put("sha256", store.hash(file))
            .put("size", Files.size(file));
      }
      jobs.complete(job, completion);
      assertEquals("SUCCEEDED", jobs.job(job).get("state"));
    }
  }

  @Test
  void realDatabaseReopenRecoversRunningLeaseAndKeepsCancellationTerminal() throws Exception {
    importPhoto();
    JsonNode first = claim();
    String id = first.path("job").path("id").asText();
    db.close();
    db = new Database(store);
    catalog = new Catalog(db, store, recipes);
    jobs = new Jobs(db, catalog, store, recipes);
    assertEquals("RETRY_WAIT", jobs.job(id).get("state"));
    assertEquals("SERVER_RESTART", jobs.job(id).get("errorCode"));
    assertEquals(
        "EXPIRED",
        db.one("SELECT state FROM job_attempt WHERE id=?", first.path("attemptId").asText())
            .get("state"));
    assertEquals(
        "STALE_ATTEMPT",
        assertThrows(ApiException.class, () -> jobs.complete(id, completion(first))).code);
    jobs.register(
        Json.read(
            "{\"workerId\":\"test-worker\",\"capabilities\":[\"INGEST\",\"PREVIEW\",\"EXPORT\"]}"));
    db.execute("UPDATE job SET not_before=NULL WHERE id=?", id);
    JsonNode second = claim();
    jobs.cancel(id);
    db.close();
    db = new Database(store);
    catalog = new Catalog(db, store, recipes);
    jobs = new Jobs(db, catalog, store, recipes);
    assertEquals("CANCELLED", jobs.job(id).get("state"));
    assertEquals(
        "CANCELLED",
        db.one("SELECT state FROM job_attempt WHERE id=?", second.path("attemptId").asText())
            .get("state"));
    assertEquals(
        "STALE_ATTEMPT",
        assertThrows(ApiException.class, () -> jobs.complete(id, completion(second))).code);
    db.validate();
  }

  @Test
  void importIdempotencyAndUnknownFilters() throws Exception {
    String project =
        tree(catalog.createProject(Json.obj().put("name", "same"))).path("id").asText();
    List<org.springframework.web.multipart.MultipartFile> files =
        List.of(new MockMultipartFile("files", "same.png", "image/png", png()));
    JsonNode a = tree(catalog.imports(project, files, "group", "one")),
        b = tree(catalog.imports(project, files, "group", "one"));
    assertEquals(a, b);
    assertEquals(1, db.query("SELECT * FROM photo_asset").size());
    try (var stream = Files.list(store.resolve("originals"))) {
      assertEquals(1, stream.count());
    }
    assertThrows(
        ApiException.class, () -> catalog.photos(project, Map.of("unsupportedFilter", "unsupported")));
  }
}

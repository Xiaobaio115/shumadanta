package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.*;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** Real SQLite/files and HTTP routing, with fixture worker outputs; pixel rendering belongs to worker tests. */
class R3MaskIntegrationTest {
  @TempDir Path temp;
  Store store;
  Database db;
  Recipe recipes;
  Catalog catalog;
  Jobs jobs;
  LocalSecurity security;
  MockMvc mvc;
  static final String WORKER = "r3-fixture-worker", HOST = "127.0.0.1:8080";

  @BeforeEach
  void setup() throws Exception {
    store = new Store(temp.toString());
    open();
  }

  void open() throws Exception {
    db = new Database(store);
    recipes = new Recipe();
    catalog = new Catalog(db, store, recipes);
    jobs = new Jobs(db, catalog, store, recipes);
    jobs.register(Json.read("{\"workerId\":\"" + WORKER + "\",\"capabilities\":[\"INGEST\",\"PREVIEW\",\"EXPORT\"]}"));
    security = new LocalSecurity("r3-test-token");
    mvc = MockMvcBuilders.standaloneSetup(new ApiController(catalog, jobs, security, db, store), new WorkerController(jobs))
        .setControllerAdvice(new Errors()).addFilters(security).build();
  }

  @AfterEach
  void close() throws Exception {
    if (db != null) db.close();
  }

  JsonNode tree(Object value) { return Json.M.valueToTree(value); }
  JsonNode data(MvcResult result) throws Exception { return Json.M.readTree(result.getResponse().getContentAsByteArray()).get("data"); }
  JsonNode claim() { return tree(jobs.claim(Json.obj().put("workerId", WORKER))); }

  byte[] image(String format, int width, int height) throws Exception {
    BufferedImage image = new BufferedImage(width, height, format.equals("PNG") ? BufferedImage.TYPE_INT_ARGB : BufferedImage.TYPE_INT_RGB);
    for (int y = 0; y < height; y++) for (int x = 0; x < width; x++) image.setRGB(x, y, (x == 0 ? 0x00 : 0x80) << 24 | 0x336699);
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    assertTrue(ImageIO.write(image, format, bytes));
    return bytes.toByteArray();
  }

  ObjectNode credentials(JsonNode claimed) {
    return Json.obj().put("attemptId", claimed.path("attemptId").asText()).put("leaseToken", claimed.path("leaseToken").asText());
  }

  ObjectNode completion(JsonNode claimed, String format, int width, int height) throws Exception {
    ObjectNode body = credentials(claimed);
    ArrayNode outputs = body.putArray("outputs");
    String type = claimed.at("/job/type").asText();
    for (String role : type.equals("INGEST") ? List.of("THUMBNAIL", "PROXY") : List.of(type)) {
      String key = claimed.get("outputPrefix").asText() + role + (format.equals("PNG") ? ".png" : ".jpg");
      byte[] bytes = image(format, width, height);
      store.prepare(key);
      Files.write(store.resolve(key), bytes);
      outputs.add(Json.obj().put("role", role).put("tempKey", key).put("sha256", Json.hash(bytes))
          .put("size", bytes.length).put("mime", format.equals("PNG") ? "image/png" : "image/jpeg")
          .put("width", width).put("height", height));
    }
    ObjectNode metrics = body.putObject("metrics");
    if (type.equals("INGEST")) metrics.putObject("metadata").put("width", width).put("height", height)
        .put("format", "PNG").put("orientation", 1).put("isRaw", false);
    return body;
  }

  JsonNode readyPhoto() throws Exception {
    String project = tree(catalog.createProject(Json.obj().put("name", "R3 临时测试"))).get("id").asText();
    JsonNode imported = tree(catalog.imports(project,
        List.of(new MockMultipartFile("files", "r3-source.png", "image/png", image("PNG", 12, 8))), "R3 fixture", Json.id()));
    JsonNode claimed = claim();
    assertEquals("INGEST", claimed.at("/job/type").asText());
    jobs.complete(claimed.at("/job/id").asText(), completion(claimed, "PNG", 12, 8));
    return tree(catalog.photo(imported.get("photoIds").get(0).asText()));
  }

  ObjectNode edits(JsonNode photo, String mode) {
    ObjectNode recipe = (ObjectNode) photo.at("/currentRevision/recipe").deepCopy();
    ObjectNode layer = R3RecipeTest.brushLayer("foreground").put("enabled", false);
    ((ObjectNode) layer.get("params")).put("saturation", .3).put("temperatureOffset", -.1);
    ((ArrayNode) recipe.get("localAdjustments")).add(layer);
    ObjectNode background = Json.obj().put("mode", mode).putNull("backgroundBlobId");
    if (mode.equals("KEEP")) background.putNull("foregroundMaskId");
    else background.put("foregroundMaskId", "foreground");
    if (mode.equals("SOLID")) background.put("color", "#aBc123");
    recipe.set("background", background);
    return recipe;
  }

  ObjectNode saveBody(JsonNode photo, JsonNode recipe) {
    ObjectNode body = Json.obj().put("parentId", photo.get("currentRevisionId").asText()).put("label", "R3 手动蒙版");
    body.set("recipe", recipe);
    return body;
  }

  JsonNode save(JsonNode photo, JsonNode recipe) {
    return tree(catalog.saveRevision(photo.get("id").asText(), saveBody(photo, recipe), photo.get("version").asText()));
  }

  ObjectNode draftBody(JsonNode photo, JsonNode recipe) {
    ObjectNode body = Json.obj().put("basisRevisionId", photo.get("currentRevisionId").asText()).put("draftHash", "draft-r3").put("maxEdge", 800);
    body.set("recipe", recipe);
    return body;
  }

  ObjectNode exportBody(JsonNode photo, String revision, String format) {
    ObjectNode body = Json.obj().put("projectId", photo.get("projectId").asText());
    body.putArray("items").add(Json.obj().put("photoId", photo.get("id").asText()).put("revisionId", revision));
    body.putObject("options").put("format", format).put("quality", 91);
    return body;
  }

  MockHttpServletRequestBuilder write(MockHttpServletRequestBuilder builder, JsonNode body, String version) {
    return builder.header("Host", HOST).header("X-Studio-Nonce", security.nonce).header("If-Match", version)
        .contentType("application/json").content(Json.str(body));
  }

  Map<String, Integer> counts() {
    Map<String, Integer> counts = new LinkedHashMap<>();
    for (String table : List.of("photo_asset", "edit_revision", "job", "job_attempt", "export_batch", "export_item", "artifact", "file_blob"))
      counts.put(table, ((Number) db.one("SELECT count(*) AS n FROM " + table).get("n")).intValue());
    return counts;
  }

  String originalHash(String photoId) throws Exception {
    return store.hash(store.resolve(Catalog.s(catalog.row(photoId), "storage_key")));
  }

  @Test
  void httpSaveDraftFormalPreviewAndExportsCarryCompleteCanonicalRecipe() throws Exception {
    JsonNode photo = readyPhoto();
    String id = photo.get("id").asText(), original = originalHash(id);
    ObjectNode input = edits(photo, "SOLID"), expected = catalog.normalize(input, catalog.row(id));
    JsonNode saved = data(mvc.perform(write(post("/api/v1/photos/" + id + "/revisions"), saveBody(photo, input), photo.get("version").asText()))
        .andExpect(status().isCreated()).andExpect(header().exists("ETag")).andExpect(jsonPath("$.requestId").isNotEmpty()).andReturn());
    assertEquals(expected, saved.at("/revision/recipe"));
    assertEquals(Json.hash(Json.canonical(expected)), saved.at("/revision/recipeHash").asText());
    JsonNode current = saved.get("photo");
    JsonNode draft = data(mvc.perform(write(post("/api/v1/photos/" + id + "/draft-previews"), draftBody(current, input), current.get("version").asText()))
        .andExpect(status().isAccepted()).andReturn());
    JsonNode formal = data(mvc.perform(write(post("/api/v1/photos/" + id + "/previews"),
        Json.obj().put("revisionId", current.get("currentRevisionId").asText()).put("maxEdge", 800), current.get("version").asText()))
        .andExpect(status().isAccepted()).andReturn());
    assertEquals(draft.get("renderKey"), formal.get("renderKey"));
    for (JsonNode preview : List.of(draft, formal)) assertEquals(expected, tree(jobs.job(preview.get("jobId").asText())).at("/request/recipe"));
    for (String format : List.of("PNG", "JPEG")) {
      JsonNode batch = data(mvc.perform(write(post("/api/v1/export-batches"),
          exportBody(current, current.get("currentRevisionId").asText(), format), current.get("version").asText())
          .header("Idempotency-Key", "r3-" + format)).andExpect(status().isAccepted()).andReturn());
      JsonNode job = tree(jobs.job(batch.at("/items/0/jobId").asText()));
      assertEquals(expected, job.at("/request/recipe"));
      assertEquals(format, job.at("/request/options/format").asText());
    }
    assertEquals(2, tree(catalog.revisions(id)).get("items").size(), "Draft did not create a revision");
    assertEquals(original, originalHash(id));
    assertEquals(4, ((Number) db.one("SELECT max(version) AS v FROM schema_version").get("v")).intValue());
  }

  @Test
  void invalidReferencesAndBrushBudgetsRollbackBothSaveAndDraftWithoutJobsOrRevisions() throws Exception {
    JsonNode photo = readyPhoto();
    String id = photo.get("id").asText(), original = originalHash(id);
    ObjectNode missing = edits(photo, "TRANSPARENT");
    ((ArrayNode) missing.get("localAdjustments")).removeAll();
    ObjectNode oversized = edits(photo, "KEEP");
    ((ArrayNode) oversized.get("localAdjustments")).set(0, R3RecipeTest.budgetLayer("foreground", 1, 257));
    ObjectNode invalidPoint = edits(photo, "SOLID");
    R3RecipeTest.replace(invalidPoint, "/localAdjustments/0/mask/strokes/1/points/0/1", BooleanNode.TRUE);
    for (var test : List.of(Map.entry(missing, "background.foregroundMaskId"),
        Map.entry(oversized, "localAdjustments[0].mask.strokes[0].points"),
        Map.entry(invalidPoint, "localAdjustments[0].mask.strokes[1].points[0][1]"))) {
      Map<String, Integer> before = counts();
      for (boolean draft : List.of(false, true)) {
        String route = "/api/v1/photos/" + id + (draft ? "/draft-previews" : "/revisions");
        MvcResult result = mvc.perform(write(post(route), draft ? draftBody(photo, test.getKey()) : saveBody(photo, test.getKey()), photo.get("version").asText()))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.error.code").value("INVALID_REQUEST"))
            .andExpect(jsonPath("$.requestId").isNotEmpty()).andReturn();
        assertTrue(Json.M.readTree(result.getResponse().getContentAsByteArray()).at("/error/message").asText().contains(test.getValue()));
        assertEquals(before, counts());
        assertEquals(photo.get("version"), tree(catalog.photo(id)).get("version"));
        assertEquals(photo.get("currentRevisionId"), tree(catalog.photo(id)).get("currentRevisionId"));
      }
    }
    assertEquals(original, originalHash(id));
    db.validate();
  }

  @Test
  void historyBranchesDraftAndExportSnapshotsSurviveReopenAndLaterEdits() throws Exception {
    JsonNode photo = readyPhoto();
    String id = photo.get("id").asText(), initial = photo.get("currentRevisionId").asText(), original = originalHash(id);
    ObjectNode input = edits(photo, "TRANSPARENT");
    JsonNode saved = save(photo, input), current = saved.get("photo");
    String first = current.get("currentRevisionId").asText();
    JsonNode frozen = saved.at("/revision/recipe");
    JsonNode batch = tree(catalog.exportBatch(exportBody(current, first, "PNG"), "frozen-r3"));
    String export = batch.at("/items/0/jobId").asText();
    ObjectNode draftRecipe = (ObjectNode) frozen.deepCopy();
    ((ObjectNode) draftRecipe.at("/localAdjustments/0/mask/strokes/0")).put("radius", .2);
    JsonNode draft = tree(catalog.preview(id, draftBody(current, draftRecipe), current.get("version").asText(), true));
    String draftJob = draft.get("jobId").asText();
    JsonNode frozenDraft = tree(jobs.job(draftJob)).get("request");
    JsonNode undone = tree(catalog.moveRevision(id, Json.obj().put("revisionId", initial), current.get("version").asText())).get("photo");
    JsonNode branched = save(undone, edits(undone, "SOLID"));
    assertEquals(initial, branched.at("/revision/parentId").asText());
    String branch = branched.at("/revision/id").asText();
    ((ObjectNode) input.at("/localAdjustments/0/mask/strokes/0")).put("radius", .49);
    db.close();
    open();
    assertEquals(branch, tree(catalog.photo(id)).get("currentRevisionId").asText());
    assertEquals(3, tree(catalog.revisions(id)).get("items").size());
    assertEquals(frozen, tree(catalog.revision(first, id)).get("recipe"));
    assertEquals(frozen, tree(jobs.job(export)).at("/request/recipe"));
    assertEquals(frozenDraft, tree(jobs.job(draftJob)).get("request"));
    JsonNode draftClaim = claim();
    assertEquals(draftJob, draftClaim.at("/job/id").asText());
    assertEquals(frozenDraft, draftClaim.at("/job/request"));
    jobs.complete(draftJob, completion(draftClaim, "PNG", 12, 8));
    JsonNode exportClaim = claim();
    assertEquals(export, exportClaim.at("/job/id").asText());
    assertEquals(first, exportClaim.at("/job/revisionId").asText());
    assertEquals(frozen, exportClaim.at("/job/request/recipe"));
    jobs.complete(export, completion(exportClaim, "PNG", 12, 8));
    assertEquals(branch, tree(catalog.photo(id)).get("currentRevisionId").asText());
    assertEquals(original, originalHash(id));
    db.validate();
  }

  @Test
  void deletingReferencedLayerRequiresKeepInSameRevisionAndUndoRestoresIt() throws Exception {
    JsonNode photo = readyPhoto(), saved = save(photo, edits(photo, "SOLID")), current = saved.get("photo");
    String id = current.get("id").asText(), originalRevision = current.get("currentRevisionId").asText();
    ObjectNode removed = (ObjectNode) saved.at("/revision/recipe").deepCopy();
    ((ArrayNode) removed.get("localAdjustments")).removeAll();
    assertEquals(400, assertThrows(ApiException.class, () -> save(current, removed)).status);
    removed.set("background", recipes.defaults(id, "ignored", 1).get("background"));
    JsonNode deleted = save(current, removed);
    assertEquals("KEEP", deleted.at("/revision/recipe/background/mode").asText());
    JsonNode restored = tree(catalog.moveRevision(id, Json.obj().put("revisionId", originalRevision), deleted.at("/photo/version").asText()));
    assertEquals(saved.at("/revision/recipe"), restored.at("/photo/currentRevision/recipe"));
    ObjectNode keep = (ObjectNode) saved.at("/revision/recipe").deepCopy();
    keep.set("background", recipes.defaults(id, "ignored", 1).get("background"));
    JsonNode kept = save(restored.get("photo"), keep);
    assertEquals(saved.at("/revision/recipe/localAdjustments"), kept.at("/revision/recipe/localAdjustments"));
  }

  @Test
  void movingAndCopyingMasksChangesRenderKeyWithoutRetargetingBackgroundOrPublishingDrafts() throws Exception {
    JsonNode photo = readyPhoto(), saved = save(photo, edits(photo, "TRANSPARENT")), current = saved.get("photo");
    String id = current.get("id").asText();
    JsonNode formal = tree(catalog.preview(id, Json.obj().put("revisionId", current.get("currentRevisionId").asText()), null, false));
    JsonNode claimed = claim();
    JsonNode done = tree(jobs.complete(claimed.at("/job/id").asText(), completion(claimed, "PNG", 12, 8)));
    String published = done.at("/artifacts/0/id").asText();
    assertEquals(published, tree(catalog.photo(id)).get("previewArtifactId").asText());
    ObjectNode moved = (ObjectNode) saved.at("/revision/recipe").deepCopy();
    R3RecipeTest.replace(moved, "/localAdjustments/0/mask/strokes/0/points/0/0", DoubleNode.valueOf(.35));
    ArrayNode layers = (ArrayNode) moved.get("localAdjustments");
    layers.insert(0, ((ObjectNode) layers.get(0)).deepCopy().put("id", "copy"));
    ObjectNode body = draftBody(current, moved).put("maxEdge", 1600);
    JsonNode draft = tree(catalog.preview(id, body, current.get("version").asText(), true));
    assertNotEquals(formal.get("renderKey"), draft.get("renderKey"));
    JsonNode request = tree(jobs.job(draft.get("jobId").asText())).get("request");
    assertEquals("foreground", request.at("/recipe/background/foregroundMaskId").asText());
    assertEquals("copy", request.at("/recipe/localAdjustments/0/id").asText());
    assertEquals(.35, request.at("/recipe/localAdjustments/1/mask/strokes/0/points/0/0").asDouble());
    JsonNode draftClaim = claim();
    jobs.complete(draftClaim.at("/job/id").asText(), completion(draftClaim, "PNG", 12, 8));
    assertEquals(published, tree(catalog.photo(id)).get("previewArtifactId").asText());
    assertEquals(saved.at("/revision/recipe"), tree(catalog.photo(id)).at("/currentRevision/recipe"));
  }

  @ParameterizedTest
  @ValueSource(strings = {"PNG", "JPEG"})
  void frozenTransparentExportsKeepFramingFormatBytesHashAndRetrySnapshot(String format) throws Exception {
    JsonNode photo = readyPhoto();
    String id = photo.get("id").asText(), original = originalHash(id);
    ObjectNode input = edits(photo, "TRANSPARENT");
    ObjectNode framing = (ObjectNode) input.get("framing");
    framing.putObject("crop").put("x", .25).put("y", .25).put("width", .5).put("height", .5);
    framing.put("rotateQuarterTurns", 1).put("flipX", true);
    JsonNode saved = save(photo, input), current = saved.get("photo"), frozen = saved.at("/revision/recipe");
    ObjectNode body = exportBody(current, current.get("currentRevisionId").asText(), format);
    JsonNode batch = tree(catalog.exportBatch(body, "r3-format"));
    assertEquals(batch, tree(catalog.exportBatch(body, "r3-format")));
    String job = batch.at("/items/0/jobId").asText();
    jobs.cancel(job);
    save(current, edits(photo, "SOLID"));
    JsonNode retry = tree(jobs.retry(job)), claimed = claim();
    assertEquals(retry.get("id"), claimed.at("/job/id"));
    assertEquals(frozen, claimed.at("/job/request/recipe"));
    ObjectNode wrongFormat = completion(claimed, format.equals("PNG") ? "JPEG" : "PNG", 4, 6);
    assertEquals(400, assertThrows(ApiException.class, () -> jobs.complete(retry.get("id").asText(), wrongFormat)).status);
    ObjectNode wrongSize = completion(claimed, format, 6, 4);
    assertEquals(400, assertThrows(ApiException.class, () -> jobs.complete(retry.get("id").asText(), wrongSize)).status);
    ObjectNode completed = completion(claimed, format, 4, 6);
    byte[] expected = Files.readAllBytes(store.resolve(completed.at("/outputs/0/tempKey").asText()));
    JsonNode done = tree(jobs.complete(retry.get("id").asText(), completed));
    String artifact = done.at("/artifacts/0/id").asText();
    MvcResult download = mvc.perform(get("/api/v1/artifacts/" + artifact + "/content").header("Host", HOST))
        .andExpect(status().isOk()).andExpect(content().contentType(format.equals("PNG") ? "image/png" : "image/jpeg"))
        .andExpect(content().bytes(expected)).andReturn();
    assertEquals(completed.at("/outputs/0/sha256").asText(), Json.hash(download.getResponse().getContentAsByteArray()));
    BufferedImage decoded = ImageIO.read(new ByteArrayInputStream(download.getResponse().getContentAsByteArray()));
    assertEquals(format.equals("PNG"), decoded.getColorModel().hasAlpha());
    assertEquals(4, decoded.getWidth());
    assertEquals(6, decoded.getHeight());
    assertEquals(frozen, tree(jobs.job(retry.get("id").asText())).at("/request/recipe"));
    assertEquals(original, originalHash(id));
    db.validate();
  }

  @Test
  void staleDraftsAndCrossPhotoExportsCannotChangeSnapshotOrCreatePartialBatch() throws Exception {
    JsonNode photo = readyPhoto(), other = readyPhoto();
    String id = photo.get("id").asText();
    ObjectNode input = edits(photo, "SOLID");
    save(photo, input);
    Map<String, Integer> before = counts();
    mvc.perform(write(post("/api/v1/photos/" + id + "/draft-previews"), draftBody(photo, input), photo.get("version").asText()))
        .andExpect(status().isConflict()).andExpect(jsonPath("$.error.code").value("VERSION_CONFLICT"));
    assertEquals(before, counts());
    JsonNode current = tree(catalog.photo(id));
    ObjectNode request = exportBody(current, current.get("currentRevisionId").asText(), "PNG");
    ((ArrayNode) request.get("items")).add(Json.obj().put("photoId", other.get("id").asText()).put("revisionId", other.get("currentRevisionId").asText()));
    assertEquals(400, assertThrows(ApiException.class, () -> catalog.exportBatch(request, "cross-photo")).status);
    assertEquals(before, counts(), "The first export job and batch must roll back when a later item is invalid");
    db.validate();
  }
}

package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.file.*;
import java.util.List;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;
import org.springframework.mock.web.MockMultipartFile;

/** MockMvc + SQLite. Real image files, simulated worker completions. */
class R68DetailRegionTest {
  @TempDir Path temp;
  private final FaceDetectionIntegrationTest h = new FaceDetectionIntegrationTest();
  private JsonNode photo;

  @BeforeEach void open() throws Exception {
    h.temp = temp;
    h.setup();
    photo = h.tree(h.catalog.photo(h.photoId));
  }

  @AfterEach void close() throws Exception { h.close(); }

  private String route() { return "/api/v1/photos/" + photo.get("id").asText(); }
  private String basis() { return photo.get("currentRevisionId").asText(); }
  private String version() { return photo.get("version").asText(); }
  private ObjectNode draft(double x, double y) {
    ObjectNode body = Json.obj().put("basisRevisionId", basis()).put("maxEdge", 256).put("previewQuality", "EXACT");
    body.set("recipe", photo.at("/currentRevision/recipe").deepCopy());
    body.putObject("detailRegion").put("x", x).put("y", y);
    return body;
  }

  private JsonNode submit(ObjectNode body, int status) throws Exception {
    return h.send(h.postJson(route() + "/draft-previews", body).header("If-Match", version()), status);
  }

  private JsonNode ticket(ObjectNode body) throws Exception { return submit(body, 202).get("data"); }
  private JsonNode job(String id) throws Exception { return h.send(get("/api/v1/jobs/" + id), 200).get("data"); }
  private JsonNode claim(ObjectNode body, String worker) throws Exception {
    JsonNode ticket = ticket(body), task = h.claim(worker);
    assertEquals(ticket.get("jobId"), task.at("/job/id"));
    assertEquals(ticket.get("renderKey"), task.at("/job/request/renderKey"));
    assertEquals(body.get("detailRegion"), task.at("/job/request/detailRegion"));
    assertEquals("EXACT", task.at("/job/request/previewQuality").asText());
    assertEquals(256, task.at("/job/request/maxEdge").intValue());
    assertFalse(task.at("/job/request/recipe").has("detailRegion"));
    return task;
  }

  private static byte[] image(String format, int w, int h) throws Exception {
    var bytes = new ByteArrayOutputStream();
    assertTrue(ImageIO.write(new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB), format, bytes));
    return bytes.toByteArray();
  }

  private void source(int w, int height) throws Exception {
    var file = new MockMultipartFile("files", "grid.png", "image/png", image("png", w, height));
    JsonNode imported = h.tree(h.catalog.imports(photo.get("projectId").asText(), List.of(file), "grid", Json.id()));
    JsonNode task = h.fixture.claim();
    ObjectNode body = h.fixture.completion(task);
    ((ObjectNode) body.at("/metrics/metadata")).put("width", w).put("height", height);
    h.jobs.complete(h.id(task), body);
    photo = h.tree(h.catalog.photo(imported.at("/photoIds/0").asText()));
  }

  private static ObjectNode rect(int left, int top, int w, int height) {
    return Json.obj().put("left", left).put("top", top).put("width", Math.min(256, w))
        .put("height", Math.min(256, height)).put("fullWidth", w).put("fullHeight", height);
  }

  private ObjectNode completion(JsonNode task, ObjectNode rect, String format, int w, int height) throws Exception {
    ObjectNode body = h.fixture.completion(task), out = (ObjectNode) body.at("/outputs/0");
    Path path = h.fixture.store.resolve(out.get("tempKey").asText());
    Files.write(path, image(format, w, height));
    out.put("width", w).put("height", height).put("mime", "image/" + format)
        .put("size", Files.size(path)).put("sha256", h.fixture.store.hash(path));
    body.withObject("metrics").put("renderMs", 17).put("effectivePreviewQuality", "EXACT").set("detailRegion", rect);
    return body;
  }

  @Test void strictDraftOnlyAndFaceAdmission() throws Exception {
    int before = h.count("job");
    for (String raw : List.of("null", "[]", "false", "{}", "{\"x\":0}", "{\"y\":1}",
        "{\"x\":0,\"y\":1,\"width\":256}", "{\"x\":\"0\",\"y\":1}", "{\"x\":false,\"y\":0}",
        "{\"x\":0,\"y\":null}", "{\"x\":-0.01,\"y\":1}", "{\"x\":1,\"y\":1.01}"))
      submit(draft(0, 0).set("detailRegion", Json.read(raw)), 400);
    for (double value : new double[]{Double.NaN, Double.NEGATIVE_INFINITY, Double.POSITIVE_INFINITY})
      assertThrows(ApiException.class, () -> h.catalog.preview(h.photoId, draft(value, .5), version(), true));
    submit(draft(0, 0).put("previewQuality", "FAST"), 400);
    submit(draft(0, 0).put("maxEdge", 256.0), 400);
    submit(draft(0, 0).put("maxEdge", 255), 400);
    submit(draft(0, 0).put("maxEdge", 1600), 400);
    ObjectNode missing = draft(0, 0); missing.remove("maxEdge"); submit(missing, 400);
    ObjectNode formal = Json.obj().put("revisionId", basis()).put("maxEdge", 256);
    formal.set("detailRegion", draft(0, 0).get("detailRegion"));
    h.send(h.postJson(route() + "/previews", formal), 400);
    ObjectNode save = Json.obj().put("parentId", basis()).set("recipe", photo.at("/currentRevision/recipe"));
    save.set("detailRegion", formal.get("detailRegion"));
    h.send(h.postJson(route() + "/revisions", save).header("If-Match", version()), 400);
    ObjectNode face = draft(.5, .5);
    ((ArrayNode) face.at("/recipe/geometry/targets")).add(R30ParametricGeometryTest.target().put("amount", .1));
    assertTrue(submit(face, 400).at("/error/message").asText().contains("faceLandmarksJobId"));
    assertEquals(before, h.count("job"));
  }

  @Test void stableLocalKeysAndUnchangedWholeKeys() throws Exception {
    ObjectNode a = draft(0, 1), b = draft(0, 1);
    b.remove("previewQuality");
    b.putObject("detailRegion").put("y", 1).put("x", 0);
    JsonNode first = ticket(a);
    assertEquals(first.get("renderKey"), ticket(b).get("renderKey"));
    assertNotEquals(first.get("renderKey"), ticket(draft(.01, 1)).get("renderKey"));
    assertNotEquals(first.get("renderKey"), ticket(draft(0, .99)).get("renderKey"));
    a.remove("detailRegion");
    JsonNode whole = ticket(a), request = job(whole.get("jobId").asText()).get("request");
    assertFalse(request.has("detailRegion"));
    assertEquals(Json.hash(Json.canonical(request.get("recipe")) + "|256|8bit-srgb-cpu-m1"), whole.get("renderKey").asText());
    assertNotEquals(first.get("renderKey"), whole.get("renderKey"));
    assertEquals(first.get("draftHash"), whole.get("draftHash"));
  }

  @ParameterizedTest
  @CsvSource({"0,1,0,145", "1,0,385,0", ".51,.62,198,120"})
  void finalGridAndPublicJobMetrics(double x, double y, int left, int top) throws Exception {
    source(641, 401);
    JsonNode task = claim(draft(x, y), "test-worker");
    String id = h.id(task);
    assertFalse(job(id).has("metrics"));
    ObjectNode expected = rect(left, top, 641, 401);
    ObjectNode body = completion(task, expected, "png", 256, 256);
    for (int i = 0; i < 2; i++)
      h.send(post("/internal/v1/jobs/" + id + "/complete").header("Authorization", "Bearer " + h.TOKEN)
          .contentType("application/json").content(Json.str(body)), 200);
    JsonNode result = job(id);
    assertEquals("SUCCEEDED", result.get("state").asText());
    assertEquals(1, result.path("metrics").size());
    assertEquals(expected, result.at("/metrics/detailRegion"));
    assertEquals(1, result.get("artifacts").size());
    expected.put("left", left + 1);
    assertEquals(409, assertThrows(ApiException.class, () -> h.jobs.complete(id, body)).status);
  }

  @Test void finalSizeIncludesCropRotationAndSuperResolution() throws Exception {
    source(641, 401);
    h.register("sr", List.of("PREVIEW", "EXPORT", "SUPER_RESOLUTION"), List.of("PNG"));
    ObjectNode draft = draft(1, .5);
    ((ObjectNode) draft.at("/recipe/framing/crop")).put("x", .25).put("width", .5).put("height", .25);
    ((ObjectNode) draft.at("/recipe/framing")).put("rotateQuarterTurns", 1);
    ((ObjectNode) draft.at("/recipe/detail/superResolution")).put("enabled", true).put("modelId", "fsrcnn-x2-v1");
    // [160,481) x [0,101) -> 101 x 321 -> 202 x 642.
    JsonNode task = claim(draft, "sr");
    ObjectNode expected = rect(0, 193, 202, 642);
    h.jobs.complete(h.id(task), completion(task, expected, "png", 202, 256));
    assertEquals(expected, job(h.id(task)).at("/metrics/detailRegion"));
  }

  private void reject(String id, ObjectNode body) {
    assertEquals(400, assertThrows(ApiException.class, () -> h.jobs.complete(id, body)).status);
    assertTrue(h.catalog.artifacts(id).isEmpty());
    assertTrue(Files.isRegularFile(h.fixture.store.resolve(body.at("/outputs/0/tempKey").asText())));
  }

  @Test void matchingThumbnailIsInsufficientAndEveryMetricIsRequired() throws Exception {
    JsonNode task = claim(draft(.5, .5), "test-worker");
    String id = h.id(task);
    // A legacy worker returning a full 12x8 PNG has exactly the expected crop dimensions.
    ObjectNode body = h.fixture.completion(task), metrics = body.withObject("metrics");
    reject(id, body);
    ObjectNode expected = rect(0, 0, 12, 8);
    for (String k : List.of("left", "top", "width", "height", "fullWidth", "fullHeight")) {
      ObjectNode wrong = expected.deepCopy();
      metrics.set("detailRegion", wrong);
      wrong.remove(k); reject(id, body);
      wrong.put(k, expected.get(k).intValue() + 1); reject(id, body);
      wrong.put(k, expected.get(k).doubleValue()); reject(id, body);
      wrong.put(k, expected.get(k).asText()); reject(id, body);
    }
    metrics.set("detailRegion", expected.deepCopy().put("extra", 42)); reject(id, body);
    metrics.set("detailRegion", expected.deepCopy().put("left", 4294967296L)); reject(id, body);
    metrics.set("detailRegion", expected);
    metrics.put("effectivePreviewQuality", "FAST"); reject(id, body);
    metrics.remove("effectivePreviewQuality");
    assertFalse(job(id).has("metrics"));
    h.jobs.complete(id, body);
    assertEquals(expected, job(id).at("/metrics/detailRegion"));
  }

  @Test void invalidFileAndShiftedInteriorDoNotPublish() throws Exception {
    source(641, 401);
    JsonNode task = claim(draft(.5, .5), "test-worker");
    String id = h.id(task);
    ObjectNode expected = rect(192, 72, 641, 401);
    reject(id, completion(task, expected.deepCopy().put("top", 73), "png", 256, 256));
    reject(id, completion(task, expected.deepCopy().put("left", 191), "png", 256, 256));
    reject(id, completion(task, expected, "jpeg", 256, 256));
    ObjectNode body = completion(task, expected, "png", 256, 160);
    reject(id, body);
    ((ObjectNode) body.at("/outputs/0")).put("height", 256);
    reject(id, body);
    assertEquals("RUNNING", job(id).path("state").asText());
  }

  @ParameterizedTest @ValueSource(booleans = {false, true})
  void onlyWholeDraftCanRepresentSavedPhoto(boolean includeWhole) throws Exception {
    ObjectNode draft = draft(.5, .5);
    JsonNode expected = NullNode.instance;
    if (includeWhole) {
      ObjectNode whole = draft.deepCopy().put("maxEdge", 1600);
      whole.remove("detailRegion");
      JsonNode ticket = ticket(whole), task = h.fixture.claim();
      String id = h.id(task);
      assertEquals(ticket.get("jobId").asText(), id);
      ObjectNode body = h.fixture.completion(task);
      body.withObject("metrics").set("detailRegion", rect(0, 0, 12, 8));
      reject(id, body);
      body.withObject("metrics").remove("detailRegion");
      h.jobs.complete(id, body);
      JsonNode result = job(id);
      assertFalse(result.has("metrics"));
      expected = result.at("/artifacts/0/id");
      assertTrue(expected.isTextual());
    }
    JsonNode task = claim(draft, "test-worker");
    h.jobs.complete(h.id(task), completion(task, rect(0, 0, 12, 8), "png", 12, 8));
    assertEquals(photo.get("previewArtifactId"), h.tree(h.catalog.photo(h.photoId)).get("previewArtifactId"));
    ObjectNode save = Json.obj().put("parentId", basis()).set("recipe", draft.get("recipe"));
    JsonNode saved = h.send(h.postJson(route() + "/revisions", save).header("If-Match", version()), 201);
    assertEquals(expected, saved.at("/data/photo/previewArtifactId"));
    assertFalse(saved.at("/data/revision/recipe").has("detailRegion"));
  }
}

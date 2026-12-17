package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import static cn.digitaltart.studio.R15ObjectSelectionTest.points;
import static cn.digitaltart.studio.R46ObjectHintsValidationTest.request;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.nio.file.Path;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class R46ObjectHintsIntegrationTest {
  @TempDir Path temp;
  R15ObjectSelectionIntegrationTest f;

  @BeforeEach void setUp() throws Exception {
    f = new R15ObjectSelectionIntegrationTest();
    f.temp = temp;
    f.setUp();
    f.jobs.register(R15ObjectSelectionTest.registration("ANALYZE", "OBJECT_REFINE", "OBJECT_REFINE_HINTS"));
  }
  @AfterEach void close() throws Exception { if (f != null) f.close(); }

  String create() { return f.create(request()).path("jobId").asText(); }
  JsonNode read(String id) { return f.tree(f.selection.get(f.photoId, id)); }
  int count(String table) { return Catalog.num(f.db.one("SELECT count(*) AS n FROM " + table), "n"); }

  ObjectNode completion(JsonNode active) {
    ObjectNode body = f.completion(active);
    ObjectNode selection = (ObjectNode) body.at("/metrics/objectSelection");
    selection.put("version", ObjectSelection.VERSION_V3).put("inputHintCount", 2).put("areaRatio", .60);
    selection.putArray("holes").add(points(.3, .3, .5, .3, .5, .5, .3, .5));
    return body;
  }

  @Test void controllerPersistsAndReplaysV3WithoutChangingPhotoRevisionsMasksOrArtifacts() throws Exception {
    JsonNode photoBefore = f.tree(f.fixture.catalog.row(f.photoId));
    int revisions = count("edit_revision"), masks = count("mask_asset"), artifacts = count("artifact");
    MockMvc mvc = MockMvcBuilders.standaloneSetup(new ObjectSelectionController(f.selection))
        .setControllerAdvice(new Errors()).build();
    String url = "/api/v1/photos/" + f.photoId + "/object-selections";
    String response = mvc.perform(post(url).contentType(MediaType.APPLICATION_JSON).content(Json.str(request())))
        .andExpect(status().isAccepted()).andReturn().getResponse().getContentAsString();
    String id = Json.read(response).at("/data/jobId").asText();
    JsonNode active = f.runningAttempt(id);
    assertEquals(request(), active.at("/job/request"));
    assertTrue(active.at("/job/revisionId").isNull());
    ObjectNode body = completion(active);
    assertEquals("SUCCEEDED", f.tree(f.jobs.complete(id, body)).path("state").asText());
    mvc.perform(get(url + "/" + id)).andExpect(status().isOk())
        .andExpect(jsonPath("$.data.selection.version").value(ObjectSelection.VERSION_V3))
        .andExpect(jsonPath("$.data.selection.inputHintCount").value(2))
        .andExpect(jsonPath("$.data.selection.holes[0][0][0]").value(.3));
    assertEquals(body.at("/metrics/objectSelection"), read(id).path("selection"));
    assertEquals("SUCCEEDED", f.tree(f.jobs.complete(id, body.deepCopy())).path("state").asText());
    ObjectNode changed = body.deepCopy();
    ((ObjectNode) changed.at("/metrics/objectSelection")).put("inputHintCount", 1);
    assertEquals(409, assertThrows(ApiException.class, () -> f.jobs.complete(id, changed)).status);
    assertEquals(photoBefore, f.tree(f.fixture.catalog.row(f.photoId)));
    assertEquals(revisions, count("edit_revision"));
    assertEquals(masks, count("mask_asset"));
    assertEquals(artifacts, count("artifact"));
    assertNotEquals(id, create());
  }

  @ParameterizedTest @ValueSource(strings = {"QUEUED", "RUNNING", "RETRY_WAIT"})
  void normalizedExactRequestsDeduplicateAcrossActiveStates(String state) {
    ObjectNode body = request();
    ((ObjectNode) body.at("/hints/0")).put("x", 0).put("y", 1);
    String id = f.create(body).path("jobId").asText();
    if (!"QUEUED".equals(state)) {
      JsonNode active = f.runningAttempt(id);
      if ("RETRY_WAIT".equals(state)) f.jobs.fail(id, f.fixture.credentials(active)
          .put("errorCode", "OBJECT_REFINE_FAILED").put("retryable", true));
    }
    ObjectNode reordered = Json.obj();
    ArrayNode hints = reordered.putArray("hints");
    for (JsonNode hint : body.path("hints")) hints.add(Json.obj().put("radius", hint.path("radius").asDouble())
        .put("y", hint.path("y").asDouble()).put("x", hint.path("x").asDouble())
        .put("kind", hint.path("kind").asText()));
    ((ObjectNode) hints.get(0)).put("x", -0.0);
    reordered.set("points", body.path("points"));
    reordered.put("analysisVersion", ObjectSelection.VERSION_V3);
    assertEquals(id, f.create(reordered).path("jobId").asText());
    assertEquals(state, read(id).path("state").asText());
    assertEquals(1, f.jobCount());
  }

  @ParameterizedTest @ValueSource(strings = {"order", "kind", "x", "y", "radius", "count", "points"})
  void changingAnyHintContentOrOrderCreatesDistinctWork(String change) {
    String id = create();
    ObjectNode changed = request();
    ArrayNode hints = (ArrayNode) changed.path("hints");
    ObjectNode first = (ObjectNode) hints.get(0);
    switch (change) {
      case "order" -> changed.set("hints", Json.M.createArrayNode().add(hints.get(1)).add(hints.get(0)));
      case "kind" -> first.put("kind", "background");
      case "x" -> first.put("x", .21);
      case "y" -> first.put("y", .21);
      case "radius" -> first.put("radius", .002);
      case "count" -> hints.remove(1);
      case "points" -> changed.set("points", points(.2, .1, .9, .1, .9, .9, .1, .9));
      default -> fail(change);
    }
    String otherId = f.create(changed).path("jobId").asText();
    assertNotEquals(id, otherId);
    assertEquals(otherId, f.create(changed.deepCopy()).path("jobId").asText());
    assertEquals(id, create());
    assertEquals(2, f.jobCount());
  }

  @ParameterizedTest
  @ValueSource(strings = {"missingHintCount", "zeroHintCount", "largeHintCount", "floatHintCount", "textHintCount", "nullHintCount",
      "hintCountMismatch", "pointCountMismatch", "missingPointsCount", "v2Result", "v1Result", "unknownVersion", "missingHoles",
      "outsideHole", "tooManyHoles", "unknownField", "echoHints", "sourceMismatch", "sizeMismatch", "artifact"})
  void malformedOrMismatchedResultsDoNotCompleteTheLeasedAttempt(String invalidCase) {
    String id = create();
    JsonNode active = f.runningAttempt(id);
    ObjectNode valid = completion(active), invalid = valid.deepCopy();
    ObjectNode selection = (ObjectNode) invalid.at("/metrics/objectSelection");
    int revisions = count("edit_revision"), artifacts = count("artifact");
    switch (invalidCase) {
      case "missingHintCount" -> selection.remove("inputHintCount");
      case "zeroHintCount" -> selection.put("inputHintCount", 0);
      case "largeHintCount" -> selection.put("inputHintCount", 33);
      case "floatHintCount" -> selection.put("inputHintCount", 2.0);
      case "textHintCount" -> selection.put("inputHintCount", "2");
      case "nullHintCount" -> selection.putNull("inputHintCount");
      case "hintCountMismatch" -> selection.put("inputHintCount", 1);
      case "pointCountMismatch" -> selection.put("inputPointCount", 3);
      case "missingPointsCount" -> selection.remove("inputPointCount");
      case "v2Result" -> { selection.put("version", ObjectSelection.VERSION_V2); selection.remove("inputHintCount"); }
      case "v1Result" -> { selection.put("version", ObjectSelection.VERSION); selection.remove("inputHintCount"); selection.remove("holes"); }
      case "unknownVersion" -> selection.put("version", "grabcut-object-v99");
      case "missingHoles" -> selection.remove("holes");
      case "outsideHole" -> selection.putArray("holes").add(points(0, 0, .2, 0, .2, .2, 0, .2));
      case "tooManyHoles" -> { ArrayNode holes = (ArrayNode) selection.path("holes"); while (holes.size() < 17) holes.add(holes.get(0).deepCopy()); }
      case "unknownField" -> selection.put("confidence", 1);
      case "echoHints" -> selection.set("hints", request().path("hints"));
      case "sourceMismatch" -> selection.put("sourceSha256", "b".repeat(64));
      case "sizeMismatch" -> selection.put("width", 13);
      case "artifact" -> invalid.putArray("outputs").addObject().put("kind", "MASK");
      default -> fail(invalidCase);
    }
    assertEquals(400, assertThrows(ApiException.class, () -> f.jobs.complete(id, invalid)).status);
    assertEquals("RUNNING", read(id).path("state").asText());
    assertTrue(read(id).path("selection").isNull());
    assertEquals("RUNNING", f.db.required("SELECT state FROM job_attempt WHERE id=?", active.path("attemptId").asText()).get("state"));
    assertEquals(revisions, count("edit_revision"));
    assertEquals(artifacts, count("artifact"));
    assertEquals("SUCCEEDED", f.tree(f.jobs.complete(id, valid)).path("state").asText());
  }

  @ParameterizedTest @ValueSource(strings = {ObjectSelection.VERSION, ObjectSelection.VERSION_V2})
  void oldVersionsRemainStrictAndWorkWithAnOldWorkerAlongsideQueuedV3(String version) {
    String v3Id = create();
    ObjectNode oldRequest = f.request();
    if (ObjectSelection.VERSION_V2.equals(version)) {
      oldRequest.remove("version");
      oldRequest.put("analysisVersion", version);
    }
    String oldId = f.create(oldRequest).path("jobId").asText();
    assertNotEquals(v3Id, oldId);
    f.jobs.register(R15ObjectSelectionTest.registration("ANALYZE", "OBJECT_REFINE").put("workerId", "old-worker"));
    JsonNode active = f.tree(f.jobs.claim(Json.obj().put("workerId", "old-worker")));
    assertEquals(oldId, active.at("/job/id").asText());
    ObjectNode body = f.completion(active);
    ObjectNode selection = (ObjectNode) body.at("/metrics/objectSelection");
    selection.put("version", version);
    if (ObjectSelection.VERSION_V2.equals(version)) selection.putArray("holes");
    selection.put("inputHintCount", 2);
    assertThrows(ApiException.class, () -> f.jobs.complete(oldId, body));
    selection.remove("inputHintCount");
    assertEquals("SUCCEEDED", f.tree(f.jobs.complete(oldId, body)).path("state").asText());
    assertFalse(read(oldId).path("selection").has("inputHintCount"));
    assertTrue(f.tree(f.jobs.claim(Json.obj().put("workerId", "old-worker"))).isNull());
    assertEquals("QUEUED", read(v3Id).path("state").asText());
    assertEquals(ObjectSelection.VERSION_V3, f.runningAttempt(v3Id).at("/job/request/analysisVersion").asText());
  }

  @ParameterizedTest @ValueSource(strings = {"INVALID_OBJECT_HINTS", "OBJECT_HINTS_UNSATISFIED"})
  void preservesExplicitWorkerHintFailuresAndAllowsFreshWork(String code) {
    String id = create();
    JsonNode active = f.runningAttempt(id);
    f.jobs.fail(id, f.fixture.credentials(active).put("errorCode", code).put("retryable", false));
    assertEquals("FAILED", read(id).path("state").asText());
    assertEquals(code, read(id).path("errorCode").asText());
    assertTrue(read(id).path("selection").isNull());
    assertNotEquals(id, create());
  }

  @Test void malformedHintsAreRejectedByControllerBeforeEnqueue() throws Exception {
    MockMvc mvc = MockMvcBuilders.standaloneSetup(new ObjectSelectionController(f.selection))
        .setControllerAdvice(new Errors()).build();
    ObjectNode body = request();
    ((ObjectNode) body.at("/hints/0")).put("radius", 0);
    mvc.perform(post("/api/v1/photos/" + f.photoId + "/object-selections")
        .contentType(MediaType.APPLICATION_JSON).content(Json.str(body)))
        .andExpect(status().isBadRequest()).andExpect(jsonPath("$.error.code").value("INVALID_OBJECT_HINTS"));
    assertEquals(0, f.jobCount());
  }
}

package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import static cn.digitaltart.studio.R15ObjectSelectionTest.points;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.nio.file.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class R44ObjectSelectionHolesIntegrationTest {
  @TempDir Path temp;
  R15ObjectSelectionIntegrationTest f;

  @BeforeEach void setUp() throws Exception {
    f = new R15ObjectSelectionIntegrationTest();
    f.temp = temp;
    f.setUp();
  }

  @AfterEach void close() throws Exception { if (f != null) f.close(); }

  ObjectNode request() {
    ObjectNode body = Json.obj().put("analysisVersion", ObjectSelection.VERSION_V2);
    body.set("points", points(.1, .1, .9, .1, .9, .9, .1, .9));
    return body;
  }

  ObjectNode completion(JsonNode active) {
    ObjectNode body = f.completion(active);
    ObjectNode selection = (ObjectNode) body.at("/metrics/objectSelection");
    selection.put("version", ObjectSelection.VERSION_V2).put("areaRatio", .60);
    selection.putArray("holes").add(points(.3, .3, .5, .3, .5, .5, .3, .5));
    return body;
  }

  String create() { return f.create(request()).path("jobId").asText(); }
  JsonNode readSelection(String id) { return f.tree(f.selection.get(f.photoId, id)); }

  @Test void v2ClaimsPersistsReadsAndReplaysWithoutLosingHolesOrCreatingArtifacts() {
    String id = create();
    assertEquals(id, create());
    JsonNode active = f.runningAttempt(id);
    assertEquals(request(), active.at("/job/request"));
    assertEquals(id, create());
    ObjectNode body = completion(active);
    assertEquals("SUCCEEDED", f.tree(f.jobs.complete(id, body)).path("state").asText());
    JsonNode saved = readSelection(id).path("selection");
    assertEquals(body.at("/metrics/objectSelection"), saved);
    JsonNode metrics = Json.read(Catalog.s(f.db.required("SELECT metrics_json FROM job_attempt WHERE id=?",
        active.path("attemptId").asText()), "metrics_json"));
    assertEquals(saved, metrics.path("objectSelection"));
    assertEquals(0, Catalog.num(f.db.one("SELECT count(*) AS n FROM artifact WHERE job_id=?", id), "n"));
    assertEquals("SUCCEEDED", f.tree(f.jobs.complete(id, body.deepCopy())).path("state").asText());
    ObjectNode changed = body.deepCopy();
    ((ObjectNode) changed.at("/metrics/objectSelection")).putArray("holes");
    assertEquals(409, assertThrows(ApiException.class, () -> f.jobs.complete(id, changed)).status);
    assertEquals(saved, readSelection(id).path("selection"));
  }

  @Test void v1AndV2DeduplicateWithinTheirOwnVersionAndOldResultsRemainReadable() {
    String oldId = f.create(f.request()).path("jobId").asText();
    String id = create();
    assertNotEquals(oldId, id);
    assertEquals(oldId, f.create(f.request()).path("jobId").asText());
    assertEquals(id, create());
    JsonNode oldAttempt = f.runningAttempt(oldId);
    f.jobs.complete(oldId, f.completion(oldAttempt));
    assertEquals(ObjectSelection.VERSION, readSelection(oldId).at("/selection/version").asText());
    assertFalse(readSelection(oldId).path("selection").has("holes"));
    JsonNode active = f.runningAttempt(id);
    f.jobs.complete(id, completion(active));
    assertEquals(ObjectSelection.VERSION_V2, readSelection(id).at("/selection/version").asText());
    assertEquals(2, f.jobCount());
  }

  @ParameterizedTest
  @ValueSource(doubles = {.002, .009999})
  void rejectsSmallV2RoughRequestsBeforeEnqueueOrWorkerDispatch(double side) {
    ObjectNode request = request();
    request.set("points", points(0, 0, side, 0, side, side, 0, side));
    // These rings remain valid output/recipe geometry (area >= 1e-6).
    assertDoesNotThrow(() -> PolygonGeometry.normalizeOutline(request.path("points"), "points"));
    ObjectNode mask = R44PolygonHolesTest.mask();
    mask.set("points", request.path("points"));
    mask.putArray("holes");
    assertDoesNotThrow(() -> R44PolygonHolesTest.normalized(mask));

    ApiException publicError = assertThrows(ApiException.class, () -> f.create(request));
    assertEquals(400, publicError.status);
    assertTrue(publicError.getMessage().contains("面积过小"));
    ApiException workerError = assertThrows(ApiException.class,
        () -> ObjectSelection.validateAnalysisRequest(request));
    assertEquals(400, workerError.status);
    assertTrue(workerError.getMessage().contains("面积过小"));
    assertEquals(0, f.jobCount());
  }

  @ParameterizedTest
  @ValueSource(doubles = {.01, .010001})
  void acceptsV2RoughRequestsAtAndAboveWorkerAreaThreshold(double side) {
    ObjectNode request = request();
    request.set("points", points(0, 0, side, 0, side, side, 0, side));
    assertDoesNotThrow(() -> ObjectSelection.validateRequest(request));
    assertDoesNotThrow(() -> ObjectSelection.validateAnalysisRequest(request));
    String id = f.create(request).path("jobId").asText();
    assertEquals(request, f.runningAttempt(id).at("/job/request"));
    assertEquals(1, f.jobCount());
  }

  @Test void normalizesNumericV2RequestsForDeduplicationWithoutChangingV1() {
    ObjectNode integers = request();
    integers.set("points", Json.read("[[0,0],[1,0],[1,1],[0,1]]"));
    ObjectNode doubles = request();
    doubles.set("points", points(0, 0, 1, 0, 1, 1, 0, 1));
    String id = f.create(integers).path("jobId").asText();
    assertEquals(id, f.create(doubles).path("jobId").asText());
    assertEquals(doubles, f.runningAttempt(id).at("/job/request"));
  }

  @ParameterizedTest
  @ValueSource(strings = {"v1ForV2", "v2ForV1", "outsideHole", "touchingHole", "missingHoles", "nonArrayHoles",
      "wrongSource", "wrongWidth", "wrongHeight", "wrongCount", "extra", "fileOutput", "areaZero", "areaNaN"})
  void rejectsWrongVersionProvenanceOrHoleGeometryBeforePublishing(String invalidCase) {
    boolean legacy = invalidCase.equals("v2ForV1");
    String id = legacy ? f.create(f.request()).path("jobId").asText() : create();
    JsonNode active = f.runningAttempt(id);
    ObjectNode body = completion(active);
    ObjectNode selection = (ObjectNode) body.at("/metrics/objectSelection");
    switch (invalidCase) {
      case "v1ForV2" -> { selection.put("version", ObjectSelection.VERSION); selection.remove("holes"); }
      case "v2ForV1" -> { }
      case "outsideHole" -> selection.putArray("holes").add(points(.01, .1, .05, .1, .05, .3, .01, .3));
      case "touchingHole" -> selection.putArray("holes").add(points(.1, .2, .4, .2, .4, .4, .1, .4));
      case "missingHoles" -> selection.remove("holes");
      case "nonArrayHoles" -> selection.putNull("holes");
      case "wrongSource" -> selection.put("sourceSha256", "f".repeat(64));
      case "wrongWidth" -> selection.put("width", 13);
      case "wrongHeight" -> selection.put("height", 9);
      case "wrongCount" -> selection.put("inputPointCount", 3);
      case "extra" -> selection.put("extra", true);
      case "fileOutput" -> body.withArray("outputs").addObject().put("role", "PREVIEW");
      case "areaZero" -> selection.put("areaRatio", 0);
      case "areaNaN" -> selection.put("areaRatio", Double.NaN);
      default -> fail(invalidCase);
    }
    assertEquals(400, assertThrows(ApiException.class, () -> f.jobs.complete(id, body)).status);
    assertEquals("RUNNING", readSelection(id).path("state").asText());
    assertTrue(readSelection(id).path("selection").isNull());
    assertEquals("RUNNING", f.db.required("SELECT state FROM job_attempt WHERE id=?",
        active.path("attemptId").asText()).get("state"));
    assertEquals(0, Catalog.num(f.db.one("SELECT count(*) AS n FROM artifact WHERE job_id=?", id), "n"));
    f.jobs.complete(id, legacy ? f.completion(active) : completion(active));
    assertEquals("SUCCEEDED", readSelection(id).path("state").asText());
  }

  @Test void legacyResultsCannotSmuggleHolesAndV2MayReturnNoHolesOrSmallPositiveArea() {
    String oldId = f.create(f.request()).path("jobId").asText();
    JsonNode oldAttempt = f.runningAttempt(oldId);
    ObjectNode oldResult = f.completion(oldAttempt);
    ((ObjectNode) oldResult.at("/metrics/objectSelection")).putArray("holes");
    assertEquals(400, assertThrows(ApiException.class, () -> f.jobs.complete(oldId, oldResult)).status);
    f.jobs.complete(oldId, f.completion(oldAttempt));
    String id = create();
    JsonNode active = f.runningAttempt(id);
    ObjectNode result = completion(active);
    ObjectNode selection = (ObjectNode) result.at("/metrics/objectSelection");
    selection.putArray("holes");
    selection.set("points", points(.2, .2, .202, .2, .202, .202, .2, .202));
    selection.put("areaRatio", 4e-6);
    f.jobs.complete(id, result);
    assertEquals(0, readSelection(id).at("/selection/holes").size());
    assertEquals(4e-6, readSelection(id).at("/selection/areaRatio").asDouble());
  }

  @Test void rejectsForeignPhotoLeaseAndReplacedAttemptWithoutAffectingReplacement() throws Exception {
    String oldId = create();
    JsonNode oldAttempt = f.runningAttempt(oldId);
    ObjectNode oldResult = completion(oldAttempt);
    ObjectNode wrongLease = oldResult.deepCopy().put("leaseToken", Json.id());
    assertEquals(409, assertThrows(ApiException.class, () -> f.jobs.complete(oldId, wrongLease)).status);
    String otherPhoto = f.fixture.importPhoto().path("photoIds").get(0).asText();
    assertEquals(404, assertThrows(ApiException.class, () -> f.selection.get(otherPhoto, oldId)).status);
    f.jobs.cancel(oldId);
    String replacementId = create();
    assertNotEquals(oldId, replacementId);
    assertEquals(409, assertThrows(ApiException.class, () -> f.jobs.complete(oldId, oldResult)).status);
    f.jobs.cancelled(oldId, f.fixture.credentials(oldAttempt));
    JsonNode active = f.runningAttempt(replacementId);
    assertEquals(409, assertThrows(ApiException.class, () -> f.jobs.complete(replacementId, oldResult)).status);
    assertEquals("RUNNING", readSelection(replacementId).path("state").asText());
    f.jobs.complete(replacementId, completion(active));
    assertEquals("CANCELLED", readSelection(oldId).path("state").asText());
    assertEquals("SUCCEEDED", readSelection(replacementId).path("state").asText());
  }

  @Test void rejectsChangedSourceBeforePersistingSelection() throws Exception {
    String id = create();
    JsonNode active = f.runningAttempt(id);
    ObjectNode result = completion(active);
    Path file = f.fixture.store.resolve(Catalog.s(f.fixture.catalog.row(f.photoId), "storage_key"));
    byte[] original = Files.readAllBytes(file);
    byte[] changed = original.clone();
    changed[changed.length - 1] ^= 1;
    Files.write(file, changed);
    assertThrows(ApiException.class, () -> f.jobs.complete(id, result));
    assertEquals("RUNNING", readSelection(id).path("state").asText());
    assertTrue(readSelection(id).path("selection").isNull());
  }

  @ParameterizedTest
  @ValueSource(strings = {"holes", "version", "unknown", "missingVersion", "futureVersion", "v1Envelope"})
  void publicV2RequestRemainsStrict(String invalidCase) {
    ObjectNode request = request();
    switch (invalidCase) {
      case "holes" -> request.putArray("holes");
      case "version" -> request.put("version", ObjectSelection.VERSION_V2);
      case "unknown" -> request.put("mask", "unexpected");
      case "missingVersion" -> request.remove("analysisVersion");
      case "futureVersion" -> request.put("analysisVersion", "grabcut-object-v99");
      case "v1Envelope" -> { request.remove("analysisVersion"); request.put("version", ObjectSelection.VERSION_V2); }
      default -> fail(invalidCase);
    }
    assertEquals(400, assertThrows(ApiException.class, () -> f.create(request)).status);
    assertEquals(0, f.jobCount());
  }


  @Test void v2RetryWaitReusesTheSameRequestButComplexFailureAllowsFreshWork() {
    String id = create();
    JsonNode active = f.runningAttempt(id);
    f.jobs.fail(id, f.fixture.credentials(active).put("errorCode", "OBJECT_REFINE_FAILED").put("retryable", true));
    assertEquals("RETRY_WAIT", readSelection(id).path("state").asText());
    assertEquals(id, create());
    // Make the retry eligible without sleeping or depending on the wall clock.
    f.db.execute("UPDATE job SET not_before=? WHERE id=?", "2000-01-01T00:00:00Z", id);
    JsonNode retry = f.runningAttempt(id);
    f.jobs.fail(id, f.fixture.credentials(retry).put("errorCode", "OBJECT_SELECTION_TOO_COMPLEX").put("retryable", false));
    assertEquals("FAILED", readSelection(id).path("state").asText());
    assertEquals("OBJECT_SELECTION_TOO_COMPLEX", readSelection(id).path("errorCode").asText());
    assertTrue(readSelection(id).path("selection").isNull());
    String fresh = create();
    assertNotEquals(id, fresh);
    assertEquals(fresh, create());
    assertEquals(2, f.jobCount());
  }

  @Test void workerWithoutObjectRefineCannotClaimV2() {
    String id = create();
    ObjectNode onlyAnalyze = R15ObjectSelectionTest.registration("ANALYZE").put("workerId", "analyze-only");
    f.jobs.register(onlyAnalyze);
    assertTrue(f.tree(f.jobs.claim(Json.obj().put("workerId", "analyze-only"))).isNull());
    assertEquals("QUEUED", readSelection(id).path("state").asText());
    assertEquals(ObjectSelection.VERSION_V2, f.runningAttempt(id).at("/job/request/analysisVersion").asText());
  }

  @Test void actualControllerAcceptsBothPublicEnvelopesAndReturnsVersionedSelection() throws Exception {
    MockMvc mvc = MockMvcBuilders.standaloneSetup(new ObjectSelectionController(f.selection))
        .setControllerAdvice(new Errors()).build();
    String url = "/api/v1/photos/" + f.photoId + "/object-selections";
    String response = mvc.perform(post(url).contentType(MediaType.APPLICATION_JSON).content(Json.str(request())))
        .andExpect(status().isAccepted()).andReturn().getResponse().getContentAsString();
    String id = Json.read(response).at("/data/jobId").asText();
    JsonNode active = f.runningAttempt(id);
    f.jobs.complete(id, completion(active));
    mvc.perform(get(url + "/" + id)).andExpect(status().isOk())
        .andExpect(jsonPath("$.data.selection.version").value(ObjectSelection.VERSION_V2))
        .andExpect(jsonPath("$.data.selection.holes[0][0][0]").value(.3));
    mvc.perform(post(url).contentType(MediaType.APPLICATION_JSON).content(Json.str(f.request())))
        .andExpect(status().isAccepted());
    assertEquals(2, f.jobCount());
  }
}

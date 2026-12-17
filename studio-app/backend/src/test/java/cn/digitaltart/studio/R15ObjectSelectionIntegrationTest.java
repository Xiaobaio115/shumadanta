package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.file.Path;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** R15 create deduplication and worker lifecycle against SQLite and imported source files. */
class R15ObjectSelectionIntegrationTest {
  @TempDir Path temp;
  BackendIntegrationTest fixture;
  Database db;
  Jobs jobs;
  ObjectSelection selection;
  String photoId;

  @BeforeEach void setUp() throws Exception {
    // Compose the existing import fixture without inheriting or rerunning its tests.
    fixture = new BackendIntegrationTest();
    fixture.temp = temp;
    fixture.setUp();
    db = fixture.db;
    jobs = fixture.jobs;
    photoId = fixture.readyPhoto().path("id").asText();
    jobs.register(R15ObjectSelectionTest.registration("ANALYZE", "OBJECT_REFINE"));
    selection = new ObjectSelection(db, fixture.catalog, jobs);
  }

  @AfterEach void close() throws Exception {
    if (fixture != null) fixture.close();
  }

  JsonNode tree(Object value) { return Json.M.valueToTree(value); }
  ObjectNode request() { return R15ObjectSelectionTest.request(.1, .1, .9, .1, .9, .9, .1, .9); }
  JsonNode create(ObjectNode body) { return tree(selection.create(photoId, body)); }
  JsonNode runningAttempt(String jobId) {
    JsonNode active = tree(jobs.claim(Json.obj().put("workerId", "r15-worker")));
    assertEquals(jobId, active.at("/job/id").asText());
    assertEquals("ANALYZE", active.at("/job/type").asText());
    assertEquals(photoId, active.at("/job/photoId").asText());
    assertFalse(active.path("attemptId").asText().isBlank());
    assertFalse(active.path("leaseToken").asText().isBlank());
    assertFalse(active.path("deadline").asText().isBlank());
    assertEquals("RUNNING", db.required("SELECT state FROM job WHERE id=?", jobId).get("state"));
    assertEquals(active.path("attemptId").asText(),
        db.required("SELECT active_attempt_id FROM job WHERE id=?", jobId).get("active_attempt_id"));
    assertEquals(active.path("leaseToken").asText(), db.required(
        "SELECT lease_token FROM job_attempt WHERE id=? AND job_id=? AND state='RUNNING'",
        active.path("attemptId").asText(), jobId).get("lease_token"));
    assertEquals(Json.read(Catalog.s(db.required("SELECT request_json FROM job WHERE id=?", jobId), "request_json")),
        active.at("/job/request"));
    return active;
  }

  ObjectNode completion(JsonNode active) {
    ObjectNode result = Json.obj().put("version", ObjectSelection.VERSION)
        .put("sourceSha256", active.at("/input/sha256").asText())
        .put("width", 12).put("height", 8).put("areaRatio", .64)
        .put("iterations", 5).put("inputPointCount", 4);
    result.set("points", active.at("/job/request/points").deepCopy());
    ObjectNode metrics = Json.obj().put("analysisMs", 12).put("decoderVersion", "cpu-m1");
    metrics.set("objectSelection", result);
    ObjectNode body = fixture.credentials(active);
    body.putArray("outputs");
    body.set("metrics", metrics);
    return body;
  }
  int jobCount() {
    return Catalog.num(db.one("SELECT count(*) AS n FROM job WHERE photo_id=? AND type='ANALYZE'", photoId), "n");
  }

  void assertCanonicalRequest(String jobId, ObjectNode body) {
    ObjectNode expected = Json.obj().put("analysisVersion", ObjectSelection.VERSION);
    expected.set("points", body.path("points"));
    String stored = Catalog.s(db.required("SELECT request_json FROM job WHERE id=?", jobId), "request_json");
    assertEquals(Json.str(expected), stored);
    assertFalse(Json.read(stored).has("version"));
  }

  @ParameterizedTest
  @ValueSource(strings = {"QUEUED", "RUNNING", "RETRY_WAIT"})
  void samePhotoAndPointsReuseCanonicalActiveRequest(String state) {
    ObjectNode body = request();
    JsonNode first = create(body);
    String jobId = first.path("jobId").asText();
    assertEquals("QUEUED", first.path("state").asText());
    assertCanonicalRequest(jobId, body);
    if (!"QUEUED".equals(state)) {
      JsonNode active = runningAttempt(jobId);
      if ("RETRY_WAIT".equals(state)) {
        jobs.fail(jobId, fixture.credentials(active)
            .put("errorCode", "OBJECT_REFINE_FAILED").put("retryable", true));
      }
    }
    assertEquals(state, db.required("SELECT state FROM job WHERE id=?", jobId).get("state"));

    // A separately constructed public body has a different field order from the queued request.
    ObjectNode repeatedBody = Json.obj();
    repeatedBody.set("points", body.path("points").deepCopy());
    repeatedBody.put("version", ObjectSelection.VERSION);
    JsonNode repeated = create(repeatedBody);
    assertEquals(jobId, repeated.path("jobId").asText());
    assertEquals(photoId, repeated.path("photoId").asText());
    assertEquals(state, repeated.path("state").asText());
    assertEquals(1, jobCount());
    assertCanonicalRequest(jobId, body);
  }

  @ParameterizedTest
  @ValueSource(strings = {"QUEUED", "RUNNING"})
  void differentPointsCreateAnotherJobForSamePhoto(String state) {
    ObjectNode firstBody = request();
    String firstId = create(firstBody).path("jobId").asText();
    if ("RUNNING".equals(state)) runningAttempt(firstId);
    ObjectNode otherBody = R15ObjectSelectionTest.request(.2, .1, .9, .1, .9, .9, .1, .9);
    JsonNode other = create(otherBody);
    String otherId = other.path("jobId").asText();
    assertNotEquals(firstId, otherId);
    assertEquals("QUEUED", other.path("state").asText());
    assertEquals(photoId, other.path("photoId").asText());
    assertCanonicalRequest(firstId, firstBody);
    assertCanonicalRequest(otherId, otherBody);
    assertEquals(firstId, create(firstBody.deepCopy()).path("jobId").asText());
    assertEquals(otherId, create(otherBody.deepCopy()).path("jobId").asText());
    assertEquals(state, db.required("SELECT state FROM job WHERE id=?", firstId).get("state"));
    assertEquals(2, jobCount());
  }

  @ParameterizedTest
  @ValueSource(strings = {"SUCCEEDED", "FAILED", "CANCELLED"})
  void terminalRequestAllowsNewJobWithSamePhotoAndPoints(String state) {
    ObjectNode body = request();
    String firstId = create(body).path("jobId").asText();
    if ("CANCELLED".equals(state)) {
      jobs.cancel(firstId);
    } else {
      JsonNode active = runningAttempt(firstId);
      if ("FAILED".equals(state)) {
        jobs.fail(firstId, fixture.credentials(active)
            .put("errorCode", "OBJECT_REFINE_FAILED").put("retryable", false));
      } else {
        assertEquals("SUCCEEDED", tree(jobs.complete(firstId, completion(active))).path("state").asText());
      }
    }
    assertEquals(state, tree(selection.get(photoId, firstId)).path("state").asText());
    JsonNode retry = create(body.deepCopy());
    String retryId = retry.path("jobId").asText();
    assertNotEquals(firstId, retryId);
    assertEquals("QUEUED", retry.path("state").asText());
    assertCanonicalRequest(firstId, body);
    assertCanonicalRequest(retryId, body);
    assertEquals(retryId, create(body.deepCopy()).path("jobId").asText());
    assertEquals(state, tree(selection.get(photoId, firstId)).path("state").asText());
    assertEquals(2, jobCount());
  }

  @Test void createClaimAndCompletePersistSelectionUsingCanonicalRequestAndRealLease() {
    ObjectNode body = request();
    String jobId = create(body).path("jobId").asText();
    assertCanonicalRequest(jobId, body);
    assertEquals(jobId, create(body.deepCopy()).path("jobId").asText());

    JsonNode active = runningAttempt(jobId);
    assertEquals(ObjectSelection.VERSION, active.at("/job/request/analysisVersion").asText());
    assertEquals(body.path("points"), active.at("/job/request/points"));
    assertFalse(active.at("/job/request").has("version"));
    assertEquals(jobId, create(body.deepCopy()).path("jobId").asText());
    assertTrue(tree(jobs.claim(Json.obj().put("workerId", "r15-worker"))).isNull());

    ObjectNode completed = completion(active);
    ObjectNode wrongLease = completed.deepCopy().put("leaseToken", Json.id());
    assertEquals(409, assertThrows(ApiException.class, () -> jobs.complete(jobId, wrongLease)).status);
    assertEquals("RUNNING", tree(selection.get(photoId, jobId)).path("state").asText());

    assertEquals("SUCCEEDED", tree(jobs.complete(jobId, completed)).path("state").asText());
    JsonNode saved = tree(selection.get(photoId, jobId));
    assertEquals("SUCCEEDED", saved.path("state").asText());
    assertEquals(1.0, saved.path("progress").asDouble());
    assertEquals(completed.at("/metrics/objectSelection"), saved.path("selection"));
    JsonNode persistedMetrics = Json.read(Catalog.s(db.required(
        "SELECT metrics_json FROM job_attempt WHERE id=? AND job_id=? AND state='SUCCEEDED'",
        active.path("attemptId").asText(), jobId), "metrics_json"));
    assertEquals(completed.at("/metrics/objectSelection"), persistedMetrics.path("objectSelection"));
    assertEquals(0, Catalog.num(db.one("SELECT count(*) AS n FROM artifact WHERE job_id=?", jobId), "n"));
    assertEquals(1, Catalog.num(db.one("SELECT count(*) AS n FROM job_attempt WHERE job_id=?", jobId), "n"));
    assertEquals("SUCCEEDED", tree(jobs.complete(jobId, completed.deepCopy())).path("state").asText());
    assertEquals(1, jobCount());
    assertCanonicalRequest(jobId, body);
  }

  @Test void publicAndAnalysisRequestValidatorsKeepDistinctVersionFields() {
    ObjectNode body = request();
    String jobId = create(body).path("jobId").asText();
    JsonNode internal = Json.read(Catalog.s(db.required("SELECT request_json FROM job WHERE id=?", jobId), "request_json"));
    assertDoesNotThrow(() -> ObjectSelection.validateRequest(body));
    assertDoesNotThrow(() -> ObjectSelection.validateAnalysisRequest(internal));
    assertEquals(400, assertThrows(ApiException.class,
        () -> ObjectSelection.validateAnalysisRequest(body)).status);
    assertEquals(400, assertThrows(ApiException.class,
        () -> selection.create(photoId, internal)).status);
    ObjectNode mixed = body.deepCopy().put("analysisVersion", ObjectSelection.VERSION);
    assertEquals(400, assertThrows(ApiException.class, () -> create(mixed)).status);
    assertEquals(1, jobCount());
  }

  @ParameterizedTest
  @ValueSource(strings = {"version", "extra", "missingVersion", "wrongVersion", "missingPoints", "shortPoints", "outOfBounds"})
  void internalAnalysisRequestRejectsWrongFieldsAndInvalidPoints(String invalidCase) {
    String jobId = create(request()).path("jobId").asText();
    ObjectNode internal = (ObjectNode) Json.read(Catalog.s(
        db.required("SELECT request_json FROM job WHERE id=?", jobId), "request_json"));
    switch (invalidCase) {
      case "version" -> internal.put("version", ObjectSelection.VERSION);
      case "extra" -> internal.put("mask", "unexpected");
      case "missingVersion" -> internal.remove("analysisVersion");
      case "wrongVersion" -> internal.put("analysisVersion", "cpu-cull-v1");
      case "missingPoints" -> internal.remove("points");
      case "shortPoints" -> internal.set("points", R15ObjectSelectionTest.points(.1, .1, .9, .1));
      case "outOfBounds" -> internal.set("points", R15ObjectSelectionTest.points(.1, .1, 1.2, .1, .9, .9));
      default -> throw new AssertionError(invalidCase);
    }
    assertEquals(400, assertThrows(ApiException.class,
        () -> ObjectSelection.validateAnalysisRequest(internal)).status);
    assertEquals("QUEUED", tree(selection.get(photoId, jobId)).path("state").asText());
    assertCanonicalRequest(jobId, request());
  }
}

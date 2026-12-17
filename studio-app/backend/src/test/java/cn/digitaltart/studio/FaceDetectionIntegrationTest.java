package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class FaceDetectionIntegrationTest {
  @TempDir Path temp;
  BackendIntegrationTest fixture;
  Database db;
  Catalog catalog;
  Jobs jobs;
  FaceDetection detection;
  LocalSecurity security;
  MockMvc mvc;
  String photoId;
  static final String HOST = "127.0.0.1:8080", TOKEN = "r8-face-test-token";

  @BeforeEach void setup() throws Exception {
    fixture = new BackendIntegrationTest(); fixture.temp = temp; fixture.setUp();
    db = fixture.db; catalog = fixture.catalog; jobs = fixture.jobs;
    photoId = fixture.readyPhoto().get("id").asText();
    register("face-worker", List.of("ANALYZE", "FACE_DETECT"), List.of("PNG"));
    detection = new FaceDetection(db, catalog, jobs);
    security = new LocalSecurity(TOKEN);
    mvc = MockMvcBuilders.standaloneSetup(new FaceDetectionController(detection), new WorkerController(jobs),
        new ApiController(catalog, jobs, security, db, fixture.store))
        .setControllerAdvice(new Errors()).addFilters(security).build();
  }
  @AfterEach void close() throws Exception { fixture.close(); }
  JsonNode tree(Object value) { return Json.M.valueToTree(value); }
  void register(String id, List<String> capabilities, List<String> decoders) {
    ObjectNode body = Json.obj().put("workerId", id);
    body.set("capabilities", tree(capabilities)); body.set("decoders", tree(decoders)); jobs.register(body);
  }
  JsonNode create() { return tree(detection.create(photoId, Json.obj())); }
  JsonNode claim(String id) { return tree(jobs.claim(Json.obj().put("workerId", id))); }
  JsonNode claim() { return claim("face-worker"); }
  String id(JsonNode claim) { return claim.at("/job/id").asText(); }
  JsonNode result(String job) { return tree(detection.get(photoId, job)); }
  ObjectNode completion(JsonNode claim) {
    ObjectNode body = fixture.credentials(claim), metrics = FaceDetectionValidationTest.metrics();
    FaceDetectionValidationTest.detection(metrics).put("sourceSha256", claim.at("/input/sha256").asText())
        .put("width", 12).put("height", 8).put("detectorWidth", 12).put("detectorHeight", 8);
    body.putArray("outputs"); body.set("metrics", metrics); return body;
  }
  void fail(JsonNode claim, boolean retryable) {
    jobs.fail(id(claim), fixture.credentials(claim).put("errorCode", "FACE_MODEL_UNAVAILABLE").put("retryable", retryable));
  }
  int count(String table) { return Catalog.num(db.one("SELECT count(*) AS n FROM " + table), "n"); }
  Map<String, Object> contentSnapshot() {
    return Catalog.map("photo", catalog.row(photoId), "revisions", db.query("SELECT * FROM edit_revision"),
        "blobs", db.query("SELECT * FROM file_blob"), "artifacts", db.query("SELECT * FROM artifact"),
        "analysis", db.query("SELECT * FROM photo_analysis"), "items", db.query("SELECT * FROM culling_run_item"));
  }
  JsonNode send(MockHttpServletRequestBuilder request, int status) throws Exception {
    return Json.M.readTree(mvc.perform(request.header("Host", HOST)).andExpect(status().is(status))
        .andReturn().getResponse().getContentAsByteArray());
  }
  MockHttpServletRequestBuilder postJson(String route, JsonNode body) {
    return post(route).header("X-Studio-Nonce", security.nonce).contentType("application/json").content(Json.str(body));
  }
  String route() { return "/api/v1/photos/" + photoId + "/face-detections"; }

  @Test void httpLifecyclePersistsOnlyMetricsAndCompletionIsIdempotentAcrossRestart() throws Exception {
    Map<String, Object> before = contentSnapshot();
    JsonNode ticket = send(postJson(route(), Json.obj()), 202).get("data");
    Set<String> keys = new HashSet<>(); ticket.fieldNames().forEachRemaining(keys::add);
    assertEquals(Set.of("jobId", "photoId", "state", "progress", "errorCode", "detection"), keys);
    assertTrue(ticket.get("detection").isNull());
    String job = ticket.get("jobId").asText();
    assertEquals(ticket, send(get(route()), 200).get("data"));
    assertEquals(ticket, send(get(route() + "/" + job), 200).get("data"));
    JsonNode active = claim();
    assertEquals(job, id(active)); assertEquals("ANALYZE", active.at("/job/type").asText());
    assertEquals(Json.obj().put("analysisVersion", FaceDetection.VERSION), active.at("/job/request"));
    assertEquals(catalog.row(photoId).get("sha256"), active.at("/input/sha256").asText());
    jobs.heartbeat(job, fixture.credentials(active).put("stage", "FACE_DETECT").put("progress", .4)
        .set("metrics", Json.obj().set("faceDetection", completion(active).at("/metrics/faceDetection"))));
    assertEquals(.4, result(job).get("progress").asDouble()); assertTrue(result(job).get("detection").isNull());
    ObjectNode body = completion(active);
    body.withObject("metrics").put("peakRssBytes", 128L * 1024 * 1024);
    String complete = "/internal/v1/jobs/" + job + "/complete";
    for (int i = 0; i < 2; i++) {
      send(post(complete).header("Authorization", "Bearer " + TOKEN).contentType("application/json").content(Json.str(body)), 200);
    }
    JsonNode result = result(job);
    assertEquals("SUCCEEDED", result.get("state").asText()); assertEquals(1, result.get("progress").asDouble());
    assertEquals(body.at("/metrics/faceDetection"), result.get("detection"));
    JsonNode stored = Json.read(Catalog.s(db.required("SELECT metrics_json FROM job_attempt WHERE id=?", active.get("attemptId").asText()), "metrics_json"));
    assertEquals(body.at("/metrics/faceDetection"), stored.get("faceDetection")); assertTrue(stored.has("completionHash"));
    assertEquals(before, contentSnapshot());
    ObjectNode changed = body.deepCopy(); changed.withObject("metrics").put("analysisMs", 999);
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(job, changed)).code);
    jobs = new Jobs(db, catalog, fixture.store, fixture.recipes);
    detection = new FaceDetection(db, catalog, jobs);
    assertEquals(result, result(job)); assertEquals("SUCCEEDED", tree(jobs.complete(job, body)).get("state").asText());
    assertEquals(before, contentSnapshot());
    assertEquals(4, Catalog.num(db.one("SELECT max(version) AS n FROM schema_version"), "n"));
  }

  @Test void creationIsAtomicUnderConcurrentRequestsAndReusesAllActiveStates() throws Exception {
    int before = count("job"); ExecutorService executor = Executors.newFixedThreadPool(2);
    try {
      Future<JsonNode> one = executor.submit(this::create), two = executor.submit(this::create);
      assertEquals(one.get(10, TimeUnit.SECONDS).get("jobId"), two.get(10, TimeUnit.SECONDS).get("jobId"));
    } finally { executor.shutdownNow(); }
    JsonNode ticket = create(), active = claim(); String job = id(active);
    assertEquals(ticket.get("jobId").asText(), job); assertEquals(job, create().get("jobId").asText());
    fail(active, true); assertEquals("RETRY_WAIT", result(job).get("state").asText());
    assertEquals(job, create().get("jobId").asText());
    db.execute("UPDATE job SET not_before=NULL WHERE id=?", job); active = claim();
    jobs.cancel(job); assertEquals("CANCEL_REQUESTED", result(job).get("state").asText());
    jobs.workers.clear(); assertEquals(job, create().get("jobId").asText());
    assertEquals(before + 1, count("job")); assertTrue(result(job).get("detection").isNull());
  }

  @Test void onlyFaceCapableMatchingDecoderCanClaimAndLegacyCullingStillCompletes() throws Exception {
    String faceJob = create().get("jobId").asText();
    register("legacy", List.of("ANALYZE"), List.of("PNG"));
    assertTrue(claim("legacy").isNull()); assertTrue(fixture.claim().isNull());
    register("wrong-decoder", List.of("ANALYZE", "FACE_DETECT"), List.of("JPEG"));
    assertTrue(claim("wrong-decoder").isNull());
    String project = Catalog.s(catalog.row(photoId), "project_id");
    Culling culling = new Culling(db, catalog, jobs);
    JsonNode run = tree(culling.create(project, Json.obj().set("photoIds", tree(List.of(photoId))), Json.id()));
    JsonNode legacy = claim("legacy");
    assertEquals(CullingAnalysis.VERSION, legacy.at("/job/request/analysisVersion").asText());
    CullingIntegrationTest cullFixture = new CullingIntegrationTest(); cullFixture.fixture = fixture;
    jobs.complete(id(legacy), cullFixture.completion(legacy));
    assertEquals("SUCCEEDED", tree(culling.get(run.get("id").asText())).get("state").asText());
    JsonNode active = claim(); assertEquals(faceJob, id(active));
    jobs.complete(faceJob, completion(active)); assertEquals("SUCCEEDED", result(faceJob).get("state").asText());
    assertEquals(1, count("photo_analysis")); assertEquals(1, count("culling_run_item"));
  }

  @Test void capabilitiesRequireLiveFaceWorkerWithDecodersAndDoNotEnableOtherAiTools() throws Exception {
    String endpoint = "/api/v1/system/capabilities";
    mvc.perform(get(endpoint).header("Host", HOST)).andExpect(status().isOk())
        .andExpect(jsonPath("$.data.tools[?(@.toolId == 'FACE_DETECT')].availability").value("READY"))
        .andExpect(jsonPath("$.data.tools[?(@.toolId == 'FACE_DETECT')].implementationState").value("IMPLEMENTED"))
        .andExpect(jsonPath("$.data.tools[?(@.toolId == 'AI_BEAUTIFY')].availability").value("BLOCKED"));
    WorkerRegistry.Worker worker = jobs.workers.get("face-worker");
    jobs.workers.put("face-worker", new WorkerRegistry.Worker(worker.capabilities(), worker.runtime(), worker.decoders(), Instant.now().minusSeconds(40)));
    mvc.perform(get(endpoint).header("Host", HOST))
        .andExpect(jsonPath("$.data.tools[?(@.toolId == 'FACE_DETECT')].availability").value("UNAVAILABLE"));
    assertEquals("FACE_DETECT_UNAVAILABLE", assertThrows(ApiException.class, this::create).code);
    register("face-worker", List.of("ANALYZE", "FACE_DETECT"), List.of());
    assertFalse(jobs.supports("FACE_DETECT", null));
    assertThrows(ApiException.class, () -> register("face-only", List.of("FACE_DETECT"), List.of("PNG")));
    register("face-worker", List.of("ANALYZE", "FACE_DETECT"), List.of("JPEG"));
    int before = count("job");
    assertEquals("FACE_DETECT_UNAVAILABLE", assertThrows(ApiException.class, this::create).code);
    register("face-worker", List.of("ANALYZE"), List.of("PNG"));
    assertEquals("FACE_DETECT_UNAVAILABLE", assertThrows(ApiException.class, this::create).code);
    assertEquals(before, count("job"));
  }

  @Test void httpRequiresEmptyBodyNonceAndMatchingPhotoAndJob() throws Exception {
    int before = count("job");
    send(post(route()).contentType("application/json").content("{}"), 403);
    for (JsonNode bad : List.of(Json.obj().put("analysisVersion", FaceDetection.VERSION), Json.obj().put("retryOf", "x"),
        Json.M.createArrayNode(), TextNode.valueOf("x"), NullNode.instance)) send(postJson(route(), bad), 400);
    assertEquals(before, count("job")); send(get(route()), 404);
    JsonNode ticket = create(); String job = ticket.get("jobId").asText();
    send(get(route() + "/missing"), 404);
    send(get("/api/v1/photos/missing/face-detections/" + job), 404);
    JsonNode other = fixture.readyPhoto();
    send(get("/api/v1/photos/" + other.get("id").asText() + "/face-detections/" + job), 404);
    String ingest = Catalog.s(db.required("SELECT id FROM job WHERE photo_id=? AND type='INGEST'", photoId), "id");
    send(get(route() + "/" + ingest), 404);
    mvc.perform(get(route() + "/" + job).header("Host", HOST)).andExpect(status().isOk())
        .andExpect(header().string("Cache-Control", "no-store")).andExpect(jsonPath("$.requestId").isNotEmpty());
  }

  @Test void malformedCompletionsNeverPublishOrMutatePhotoAndCanBeCorrected() {
    create(); JsonNode active = claim(); String job = id(active); Map<String, Object> before = contentSnapshot();
    List<Consumer<ObjectNode>> corruptions = List.of(
        b -> ((ArrayNode) b.get("outputs")).add(Json.obj().put("role", "PREVIEW")),
        b -> b.remove("outputs"), b -> b.set("outputs", Json.obj()), b -> b.remove("metrics"),
        b -> b.withObject("metrics").put("analysis", "legacy"),
        b -> ((ObjectNode) b.at("/metrics/faceDetection")).put("sourceSha256", "a".repeat(64)),
        b -> ((ObjectNode) b.at("/metrics/faceDetection")).put("modelSha256", "b".repeat(64)),
        b -> ((ObjectNode) b.at("/metrics/faceDetection")).put("width", 8),
        b -> ((ObjectNode) b.at("/metrics/faceDetection/faces/0")).put("x", 2));
    for (Consumer<ObjectNode> corruption : corruptions) {
      ObjectNode body = completion(active); corruption.accept(body);
      assertThrows(ApiException.class, () -> jobs.complete(job, body));
      assertEquals("RUNNING", result(job).get("state").asText()); assertTrue(result(job).get("detection").isNull());
      assertEquals("RUNNING", db.required("SELECT state FROM job_attempt WHERE id=?", active.get("attemptId").asText()).get("state"));
      assertEquals(before, contentSnapshot());
    }
    jobs.complete(job, completion(active)); assertEquals("SUCCEEDED", result(job).get("state").asText());
  }

  @ParameterizedTest @ValueSource(strings = {"PENDING", "MISSING", "DIMENSIONS", "TAMPERED", "DELETED"})
  void sourceChangesAreRejectedAtCreateRetryAndComplete(String problem) throws Exception {
    JsonNode ticket = create(), active = claim(); String job = id(active);
    Map<String, Object> photo = catalog.row(photoId); Path source = fixture.store.resolve(Catalog.s(photo, "storage_key"));
    byte[] bytes = Files.readAllBytes(source);
    switch (problem) {
      case "PENDING" -> db.execute("UPDATE photo_asset SET import_state='PENDING' WHERE id=?", photoId);
      case "MISSING" -> db.execute("UPDATE file_blob SET state='MISSING' WHERE id=?", photo.get("original_blob_id"));
      case "DIMENSIONS" -> db.execute("UPDATE file_blob SET width=13 WHERE id=?", photo.get("original_blob_id"));
      case "TAMPERED" -> { byte[] changed = bytes.clone(); changed[changed.length - 1] ^= 1; Files.write(source, changed); }
      case "DELETED" -> Files.delete(source);
    }
    assertThrows(ApiException.class, () -> jobs.complete(job, completion(active)));
    assertTrue(result(job).get("detection").isNull());
    fail(active, false); int before = count("job");
    assertThrows(ApiException.class, this::create); assertThrows(ApiException.class, () -> jobs.retry(job));
    assertEquals(before, count("job"));
    assertEquals(ticket.get("jobId").asText(), job);
  }

  @Test void cancellationWinsOverCompletionAndManualRetryNeedsCapabilityWithoutCullingRows() {
    String job = create().get("jobId").asText(); jobs.cancel(job);
    assertEquals("CANCELLED", result(job).get("state").asText()); assertTrue(claim().isNull());
    jobs.workers.remove("face-worker"); int before = count("job");
    assertEquals("FACE_DETECT_UNAVAILABLE", assertThrows(ApiException.class, () -> jobs.retry(job)).code);
    assertEquals(before, count("job"));
    register("face-worker", List.of("ANALYZE", "FACE_DETECT"), List.of("JPEG"));
    assertEquals("FACE_DETECT_UNAVAILABLE", assertThrows(ApiException.class, () -> jobs.retry(job)).code);
    register("face-worker", List.of("ANALYZE", "FACE_DETECT"), List.of("PNG"));
    JsonNode retry = tree(jobs.retry(job)); String next = retry.get("id").asText();
    assertNotEquals(job, next); assertEquals(Json.obj().put("analysisVersion", FaceDetection.VERSION), retry.get("request"));
    assertEquals("ALREADY_RETRIED", assertThrows(ApiException.class, () -> jobs.retry(job)).code);
    JsonNode active = claim(); jobs.cancel(next);
    assertEquals("CANCEL_REQUESTED", assertThrows(ApiException.class, () -> jobs.complete(next, completion(active))).code);
    assertTrue(tree(jobs.heartbeat(next, fixture.credentials(active).put("stage", "CANCELLING").put("progress", .5))).get("cancelRequested").asBoolean());
    jobs.cancelled(next, fixture.credentials(active));
    assertEquals("CANCELLED", result(next).get("state").asText()); assertTrue(result(next).get("detection").isNull());
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(next, completion(active))).code);
    assertEquals(0, count("culling_run_item"));
  }

  @Test void failuresExpireRetryAutomaticallyAndOldLeasesCannotPublish() {
    String job = create().get("jobId").asText(); JsonNode first = claim();
    fail(first, true); assertEquals("RETRY_WAIT", result(job).get("state").asText());
    assertTrue(claim().isNull()); assertTrue(result(job).get("detection").isNull());
    db.execute("UPDATE job SET not_before=NULL WHERE id=?", job); JsonNode second = claim();
    assertNotEquals(first.get("attemptId"), second.get("attemptId"));
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(job, completion(first))).code);
    db.execute("UPDATE job SET lease_until=? WHERE id=?", Instant.now().minusSeconds(5).toString(), job);
    jobs.recoverExpired(); assertEquals("RETRY_WAIT", result(job).get("state").asText());
    assertEquals("EXPIRED", db.required("SELECT state FROM job_attempt WHERE id=?", second.get("attemptId").asText()).get("state"));
    db.execute("UPDATE job SET not_before=NULL WHERE id=?", job); JsonNode third = claim();
    fail(third, true); assertEquals("FAILED", result(job).get("state").asText());
    assertEquals("FACE_MODEL_UNAVAILABLE", result(job).get("errorCode").asText()); assertTrue(result(job).get("detection").isNull());
    JsonNode retry = tree(jobs.retry(job)), active = claim();
    assertEquals(retry.get("id").asText(), id(active));
    ObjectNode body = completion(active); ((ObjectNode) body.at("/metrics/faceDetection")).putArray("faces");
    jobs.complete(id(active), body); assertTrue(result(id(active)).get("detection").get("faces").isEmpty());
    assertEquals("ALREADY_RETRIED", assertThrows(ApiException.class, () -> jobs.retry(job)).code);
    assertEquals(id(active), tree(detection.latest(photoId)).get("jobId").asText());
  }

  @ParameterizedTest @ValueSource(booleans = {false, true})
  void restartRecoversRunningAndCancelledJobsWithoutExposingHeartbeatResults(boolean cancel) {
    String job = create().get("jobId").asText(); JsonNode active = claim();
    jobs.heartbeat(job, fixture.credentials(active).put("stage", "FACE_DETECT").put("progress", .3)
        .set("metrics", completion(active).get("metrics")));
    if (cancel) jobs.cancel(job);
    jobs = new Jobs(db, catalog, fixture.store, fixture.recipes); detection = new FaceDetection(db, catalog, jobs);
    assertEquals(cancel ? "CANCELLED" : "RETRY_WAIT", result(job).get("state").asText());
    assertTrue(result(job).get("detection").isNull());
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(job, completion(active))).code);
    register("legacy", List.of("ANALYZE"), List.of("PNG"));
    db.execute("UPDATE job SET not_before=NULL WHERE id=?", job); assertTrue(claim("legacy").isNull());
    register("face-worker", List.of("ANALYZE", "FACE_DETECT"), List.of("PNG"));
    if (cancel) jobs.retry(job);
    JsonNode next = claim(); jobs.complete(id(next), completion(next));
    assertEquals("SUCCEEDED", result(id(next)).get("state").asText());
  }

  @Test void activeJobBlocksCompetingManualRetryAndFailAfterCancellationStaysCancelled() {
    String old = create().get("jobId").asText(); JsonNode first = claim(); fail(first, false);
    String next = create().get("jobId").asText(); int before = count("job");
    assertEquals("ALREADY_RETRIED", assertThrows(ApiException.class, () -> jobs.retry(old)).code);
    assertEquals(before, count("job")); JsonNode active = claim(); jobs.cancel(next); fail(active, true);
    assertEquals("CANCELLED", result(next).get("state").asText()); assertTrue(result(next).get("detection").isNull());
  }
}

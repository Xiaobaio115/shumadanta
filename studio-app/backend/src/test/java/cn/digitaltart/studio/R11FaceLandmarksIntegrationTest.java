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
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class R11FaceLandmarksIntegrationTest {
  @TempDir Path temp;
  FaceDetectionIntegrationTest base;
  Database db;
  Catalog catalog;
  Jobs jobs;
  FaceDetection detection;
  String photoId;
  static final String WORKER = "r11-landmarks-worker";
  static final List<String> CAPS = List.of("ANALYZE", "FACE_DETECT", "FACE_LANDMARKS");

  @BeforeEach void setup() throws Exception {
    // Reuse fixture helpers through composition; do not inherit/re-run the R8 tests.
    base = new FaceDetectionIntegrationTest(); base.temp = temp; base.setup();
    db = base.db; catalog = base.catalog; jobs = base.jobs; detection = base.detection; photoId = base.photoId;
    register(WORKER, CAPS, List.of("PNG")); mvc();
  }
  @AfterEach void close() throws Exception { base.close(); }
  void mvc() {
    base.mvc = MockMvcBuilders.standaloneSetup(new FaceDetectionController(detection), new FaceLandmarksController(detection),
        new WorkerController(jobs), new ApiController(catalog, jobs, base.security, db, base.fixture.store))
        .setMessageConverters(new MappingJackson2HttpMessageConverter(Json.M))
        .setControllerAdvice(new Errors()).addFilters(base.security).build();
  }
  JsonNode tree(Object value) { return Json.M.valueToTree(value); }
  void register(String id, List<String> caps, List<String> decoders) {
    ObjectNode body = Json.obj().put("workerId", id);
    body.set("capabilities", tree(caps)); body.set("decoders", tree(decoders)); jobs.register(body);
  }
  String route() { return "/api/v1/photos/" + photoId + "/face-landmarks"; }
  String id(JsonNode claim) { return claim.at("/job/id").asText(); }
  JsonNode create() { return tree(detection.createLandmarks(photoId, Json.obj())); }
  JsonNode result(String job) { return tree(detection.getLandmarks(photoId, job)); }
  JsonNode claim(String worker) { return tree(jobs.claim(Json.obj().put("workerId", worker))); }
  JsonNode claim() { return claim(WORKER); }
  ObjectNode credentials(JsonNode claim) { return base.fixture.credentials(claim); }
  ObjectNode completion(JsonNode claim) {
    ObjectNode body = credentials(claim), metrics = FaceDetection.LANDMARKS_VERSION.equals(claim.at("/job/request/analysisVersion").asText())
        ? R11FaceLandmarksValidationTest.metrics() : FaceDetectionValidationTest.metrics();
    FaceDetectionValidationTest.detection(metrics).put("sourceSha256", claim.at("/input/sha256").asText())
        .put("width", 12).put("height", 8).put("detectorWidth", 12).put("detectorHeight", 8);
    body.putArray("outputs"); body.set("metrics", metrics); return body;
  }
  void fail(JsonNode claim, boolean retryable) {
    jobs.fail(id(claim), credentials(claim).put("errorCode", "FACE_LANDMARKS_MODEL_UNAVAILABLE").put("retryable", retryable));
  }
  String sourceHash() { return base.fixture.store.hash(base.fixture.store.resolve(Catalog.s(catalog.row(photoId), "storage_key"))); }
  Map<String, Object> snapshot() { return base.contentSnapshot(); }
  int count(String table) { return base.count(table); }
  void makeReady(String job) { db.execute("UPDATE job SET not_before=NULL WHERE id=?", job); }
  JsonNode capability(String capability) throws Exception {
    JsonNode tools = base.send(get("/api/v1/system/capabilities"), 200).at("/data/tools");
    for (JsonNode tool : tools) if (capability.equals(tool.path("toolId").asText())) return tool;
    Assertions.fail("missing capability " + capability); return null;
  }

  @Test void httpLifecyclePersistsMeshOnlyInAttemptAndSurvivesDatabaseReopen() throws Exception {
    Map<String, Object> before = snapshot(); String hash = sourceHash();
    JsonNode ticket = base.send(base.postJson(route(), Json.obj()), 202).get("data");
    assertEquals(Set.of("jobId", "photoId", "state", "progress", "errorCode", "detection"),
        Json.M.convertValue(ticket, Map.class).keySet());
    String job = ticket.get("jobId").asText(); JsonNode active = claim();
    assertEquals(job, id(active)); assertEquals("ANALYZE", active.at("/job/type").asText());
    assertEquals(Json.obj().put("analysisVersion", FaceDetection.LANDMARKS_VERSION), active.at("/job/request"));
    jobs.heartbeat(job, credentials(active).put("stage", "FACE_LANDMARKS").put("progress", .6).set("metrics", completion(active).get("metrics")));
    assertEquals(.6, result(job).get("progress").asDouble()); assertTrue(result(job).get("detection").isNull());
    ObjectNode body = completion(active);
    String complete = "/internal/v1/jobs/" + job + "/complete";
    base.send(post(complete).contentType("application/json").content(Json.str(body)), 401);
    for (int i = 0; i < 2; i++) base.send(post(complete).header("Authorization", "Bearer " + FaceDetectionIntegrationTest.TOKEN)
        .contentType("application/json").content(Json.str(body)), 200);
    JsonNode done = result(job);
    assertEquals("SUCCEEDED", done.get("state").asText()); assertEquals(1, done.get("progress").asDouble());
    assertEquals(body.at("/metrics/faceDetection"), done.get("detection"));
    assertEquals(done, base.send(get(route()), 200).get("data"));
    base.mvc.perform(get(route() + "/" + job).header("Host", FaceDetectionIntegrationTest.HOST))
        .andExpect(status().isOk()).andExpect(header().string("Cache-Control", "no-store"));
    JsonNode stored = Json.read(Catalog.s(db.required("SELECT metrics_json FROM job_attempt WHERE id=?", active.get("attemptId").asText()), "metrics_json"));
    assertTrue(stored.has("completionHash")); assertEquals(body.at("/metrics/faceDetection"), stored.get("faceDetection"));
    assertEquals(before, snapshot()); assertEquals(hash, sourceHash());
    ObjectNode changed = body.deepCopy(); changed.withObject("metrics").put("analysisMs", 999);
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(job, changed)).code);
    db.close(); base.fixture.db = base.db = db = new Database(base.fixture.store);
    base.fixture.catalog = base.catalog = catalog = new Catalog(db, base.fixture.store, base.fixture.recipes);
    base.fixture.jobs = base.jobs = jobs = new Jobs(db, catalog, base.fixture.store, base.fixture.recipes);
    base.detection = detection = new FaceDetection(db, catalog, jobs); mvc();
    assertEquals(done, result(job)); assertEquals("SUCCEEDED", tree(jobs.complete(job, body)).get("state").asText());
    assertEquals(before, snapshot()); assertEquals(hash, sourceHash());
    assertEquals(4, Catalog.num(db.one("SELECT max(version) AS n FROM schema_version"), "n"));
  }

  @Test void strictEmptyPostAndPhotoJobVersionBoundaries() throws Exception {
    int before = count("job"); base.send(get(route()), 404);
    base.send(post(route()).contentType("application/json").content("{}"), 403);
    for (String bad : List.of("", " ", "null", "[]", "false", "0", "\"x\"", "{}{}", "{} false", "{", "{\"unknown\":1}",
        "{\"analysisVersion\":\"mediapipe-landmarks-v1\"}", "{\"retryOf\":\"x\"}")) {
      base.send(post(route()).header("X-Studio-Nonce", base.security.nonce).contentType("application/json").content(bad), 400);
    }
    assertEquals(before, count("job"));
    String job = create().get("jobId").asText(); base.send(get(route() + "/missing"), 404);
    base.send(get("/api/v1/photos/missing/face-landmarks/" + job), 404);
    JsonNode other = base.fixture.readyPhoto();
    base.send(get("/api/v1/photos/" + other.get("id").asText() + "/face-landmarks/" + job), 404);
    String ingest = Catalog.s(db.required("SELECT id FROM job WHERE photo_id=? AND type='INGEST'", photoId), "id");
    base.send(get(route() + "/" + ingest), 404); base.send(get(base.route() + "/" + job), 404);
    base.send(get(base.route()), 404);
  }

  @Test void concurrentCreationDeduplicatesPerVersionAndLatestNeverLeaksOrFallsBack() throws Exception {
    int before = count("job"); ExecutorService pool = Executors.newFixedThreadPool(4);
    try {
      Future<JsonNode> a = pool.submit(this::create), b = pool.submit(this::create);
      Future<JsonNode> c = pool.submit(base::create), d = pool.submit(base::create);
      assertEquals(a.get(10, TimeUnit.SECONDS), b.get(10, TimeUnit.SECONDS));
      assertEquals(c.get(10, TimeUnit.SECONDS), d.get(10, TimeUnit.SECONDS));
      assertNotEquals(a.get().get("jobId"), c.get().get("jobId"));
    } finally { pool.shutdownNow(); }
    assertEquals(before + 2, count("job"));
    String meshJob = create().get("jobId").asText(), oldJob = base.create().get("jobId").asText();
    for (int i = 0; i < 2; i++) { JsonNode active = claim(); jobs.complete(id(active), completion(active)); }
    assertEquals(meshJob, tree(detection.latestLandmarks(photoId)).get("jobId").asText());
    assertEquals(oldJob, tree(detection.latest(photoId)).get("jobId").asText());
    assertEquals(404, assertThrows(ApiException.class, () -> detection.getLandmarks(photoId, oldJob)).status);
    assertEquals(404, assertThrows(ApiException.class, () -> detection.get(photoId, meshJob)).status);
    assertEquals(FaceDetection.FIELDS.length, tree(detection.get(photoId, oldJob)).get("detection").size());
    assertFalse(tree(detection.get(photoId, oldJob)).at("/detection/faces/0").has("mesh"));
    String newer = create().get("jobId").asText(); jobs.cancel(newer);
    assertEquals(newer, tree(detection.latestLandmarks(photoId)).get("jobId").asText());
    assertTrue(tree(detection.latestLandmarks(photoId)).get("detection").isNull());
    assertEquals(oldJob, tree(detection.latest(photoId)).get("jobId").asText());
    assertEquals("SUCCEEDED", result(meshJob).get("state").asText());
  }

  @ParameterizedTest @ValueSource(booleans = {false, true})
  void completionMustMatchFrozenRequestVersionInBothDirections(boolean landmarks) {
    String job = (landmarks ? create() : base.create()).get("jobId").asText(); JsonNode active = claim();
    Map<String, Object> before = snapshot(); ObjectNode bad = completion(active);
    ObjectNode wrong = landmarks ? FaceDetectionValidationTest.metrics() : R11FaceLandmarksValidationTest.metrics();
    FaceDetectionValidationTest.detection(wrong).put("sourceSha256", active.at("/input/sha256").asText())
        .put("width", 12).put("height", 8).put("detectorWidth", 12).put("detectorHeight", 8);
    bad.set("metrics", wrong);
    assertEquals(400, assertThrows(ApiException.class, () -> jobs.complete(job, bad)).status);
    assertEquals("RUNNING", jobs.job(job).get("state")); assertEquals(before, snapshot());
    jobs.complete(job, completion(active));
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(job, bad)).code);
  }

  @Test void capabilitiesRequireSameLiveWorkerWithBothPrerequisitesAndDecoder() throws Exception {
    JsonNode tool = capability("FACE_LANDMARKS");
    assertEquals("READY", tool.get("availability").asText()); assertEquals("IMPLEMENTED", tool.get("implementationState").asText());
    assertTrue(tool.get("supportedRecipeVersions").isEmpty()); assertEquals(478, tool.at("/inputLimits/meshPoints").asInt());
    assertEquals("BLOCKED", capability("AI_BEAUTIFY").get("availability").asText());
    assertEquals("BLOCKED", capability("AI_BACKGROUND").get("availability").asText());
    assertEquals("BLOCKED", capability("AI_ERASE").get("availability").asText());
    for (List<String> missing : List.of(List.of("FACE_LANDMARKS"), List.of("ANALYZE", "FACE_LANDMARKS"), List.of("FACE_DETECT", "FACE_LANDMARKS")))
      assertEquals(400, assertThrows(ApiException.class, () -> register("bad", missing, List.of("PNG"))).status);
    WorkerRegistry.Worker good = jobs.workers.get(WORKER);
    jobs.workers.put(WORKER, new WorkerRegistry.Worker(good.capabilities(), good.runtime(), good.decoders(), Instant.now().minusSeconds(40)));
    assertEquals("UNAVAILABLE", capability("FACE_LANDMARKS").get("availability").asText());
    assertEquals("FACE_LANDMARKS_UNAVAILABLE", assertThrows(ApiException.class, this::create).code);
    register(WORKER, CAPS, List.of()); assertFalse(jobs.supports("FACE_LANDMARKS", null));
    register(WORKER, CAPS, List.of("JPEG"));
    // The old worker has PNG but cannot lend that decoder to the landmarks worker.
    assertEquals("FACE_LANDMARKS_UNAVAILABLE", assertThrows(ApiException.class, this::create).code);
    assertEquals("READY", capability("FACE_DETECT").get("availability").asText());
    for (Set<String> split : List.of(Set.of("FACE_LANDMARKS"), Set.of("ANALYZE", "FACE_LANDMARKS"), Set.of("FACE_DETECT", "FACE_LANDMARKS"))) {
      jobs.workers.put(WORKER, new WorkerRegistry.Worker(split, Json.obj(), tree(List.of("PNG")), Instant.now()));
      assertFalse(jobs.supports("FACE_LANDMARKS", "PNG"));
      assertEquals("UNAVAILABLE", capability("FACE_LANDMARKS").get("availability").asText());
      assertEquals("FACE_LANDMARKS_UNAVAILABLE", assertThrows(ApiException.class, this::create).code);
    }
    jobs.workers.remove(WORKER);
    assertEquals("UNAVAILABLE", capability("FACE_LANDMARKS").get("availability").asText());
    LocalSecurity unconfigured = new LocalSecurity("");
    register(WORKER, CAPS, List.of("PNG"));
    org.springframework.http.ResponseEntity<?> response = (org.springframework.http.ResponseEntity<?>)
        new ApiController(catalog, jobs, unconfigured, db, base.fixture.store).capabilities(new org.springframework.mock.web.MockHttpServletRequest());
    for (JsonNode item : tree(response.getBody()).at("/data/tools"))
      if (item.path("toolId").asText().equals("FACE_LANDMARKS")) assertEquals("UNAVAILABLE", item.path("availability").asText());
  }

  @ParameterizedTest @ValueSource(strings = {"PNG", "JPEG", "RAW"})
  void creationClaimAndManualRetryRequireSameWorkerDecoder(String decoder) {
    ObjectNode metadata = (ObjectNode) Json.read(Catalog.s(catalog.row(photoId), "metadata_json"));
    metadata.put("format", decoder).put("isRaw", decoder.equals("RAW"));
    db.execute("UPDATE photo_asset SET metadata_json=? WHERE id=?", Json.str(metadata), photoId);
    register(WORKER, CAPS, List.of(decoder)); String job = create().get("jobId").asText();
    register("legacy", List.of("ANALYZE"), List.of(decoder));
    register("face-worker", List.of("ANALYZE", "FACE_DETECT"), List.of(decoder));
    assertTrue(claim("legacy").isNull()); assertTrue(claim("face-worker").isNull());
    String wrongDecoder = decoder.equals("JPEG") ? "PNG" : "JPEG";
    register(WORKER, CAPS, List.of(wrongDecoder)); assertTrue(claim().isNull());
    jobs.cancel(job); int before = count("job");
    assertEquals("FACE_LANDMARKS_UNAVAILABLE", assertThrows(ApiException.class, () -> jobs.retry(job)).code);
    assertEquals(before, count("job"));
    register(WORKER, CAPS, List.of(decoder));
    JsonNode retry = tree(jobs.retry(job)); JsonNode active = claim();
    assertEquals(retry.get("id").asText(), id(active));
    assertEquals(Json.obj().put("analysisVersion", FaceDetection.LANDMARKS_VERSION), active.at("/job/request"));
    jobs.complete(id(active), completion(active)); assertEquals("SUCCEEDED", result(id(active)).get("state").asText());
  }

  @Test void queuedLandmarksDoNotBlockLegacyYunetOrCullingCompletionAndRetry() {
    String meshJob = create().get("jobId").asText();
    String oldJob = base.create().get("jobId").asText();
    JsonNode old = claim("face-worker"); assertEquals(oldJob, id(old)); jobs.complete(oldJob, completion(old));
    assertFalse(tree(detection.get(photoId, oldJob)).at("/detection/faces/0").has("mesh"));
    register("legacy", List.of("ANALYZE"), List.of("PNG"));
    Culling culling = new Culling(db, catalog, jobs);
    JsonNode run = tree(culling.create(Catalog.s(catalog.row(photoId), "project_id"), Json.obj().set("photoIds", tree(List.of(photoId))), Json.id()));
    JsonNode first = claim("legacy"); assertEquals(CullingAnalysis.VERSION, first.at("/job/request/analysisVersion").asText());
    jobs.fail(id(first), credentials(first).put("errorCode", "ANALYSIS_FAILED").put("retryable", false));
    String retry = tree(jobs.retry(id(first))).get("id").asText(); JsonNode active = claim("legacy"); assertEquals(retry, id(active));
    CullingIntegrationTest cull = new CullingIntegrationTest(); cull.fixture = base.fixture;
    jobs.complete(retry, cull.completion(active)); assertEquals("SUCCEEDED", tree(culling.get(run.get("id").asText())).get("state").asText());
    assertTrue(claim("legacy").isNull()); assertTrue(claim("face-worker").isNull());
    active = claim(); assertEquals(meshJob, id(active)); jobs.complete(meshJob, completion(active));
    assertEquals(1, count("photo_analysis")); assertEquals(1, count("culling_run_item"));
  }

  @Test void activeStatesReuseOnlySameVersionAndRetryLineageNeverAltersWorkerRequest() {
    String job = create().get("jobId").asText(); JsonNode first = claim();
    assertEquals(job, create().get("jobId").asText());
    fail(first, true); assertEquals("RETRY_WAIT", result(job).get("state").asText());
    assertEquals(job, create().get("jobId").asText()); makeReady(job);
    JsonNode second = claim(); jobs.cancel(job);
    assertEquals("CANCEL_REQUESTED", result(job).get("state").asText());
    jobs.workers.remove(WORKER); assertEquals(job, create().get("jobId").asText());
    assertEquals("CANCEL_REQUESTED", assertThrows(ApiException.class, () -> jobs.complete(job, completion(second))).code);
    assertTrue(tree(jobs.heartbeat(job, credentials(second).put("stage", "CANCELLING").put("progress", .7))).get("cancelRequested").asBoolean());
    jobs.cancelled(job, credentials(second));
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(job, completion(second))).code);
    assertEquals("FACE_LANDMARKS_UNAVAILABLE", assertThrows(ApiException.class, () -> jobs.retry(job)).code);
    register(WORKER, CAPS, List.of("PNG"));
    String old = base.create().get("jobId").asText(); // Other version must not block landmarks retry.
    JsonNode retry = tree(jobs.retry(job)); String next = retry.get("id").asText();
    assertEquals(Json.obj().put("analysisVersion", FaceDetection.LANDMARKS_VERSION), retry.get("request"));
    assertEquals("ALREADY_RETRIED", assertThrows(ApiException.class, () -> jobs.retry(job)).code);
    jobs.cancel(old); jobs.cancel(next);
    assertEquals("CANCELLED", result(next).get("state").asText()); assertTrue(claim().isNull());
    String failed = tree(jobs.retry(next)).get("id").asText(); JsonNode third = claim();
    assertEquals(failed, id(third)); fail(third, false);
    String newer = create().get("jobId").asText();
    assertEquals("ALREADY_RETRIED", assertThrows(ApiException.class, () -> jobs.retry(failed)).code);
    JsonNode fourth = claim(); assertEquals(newer, id(fourth)); jobs.cancel(newer); fail(fourth, true);
    assertEquals("CANCELLED", result(newer).get("state").asText()); assertEquals(0, count("culling_run_item"));
  }

  @Test void automaticRetryAndLeaseExpiryRejectOldWorkersTokensAndStaleResults() {
    String job = create().get("jobId").asText(); JsonNode first = claim(); ObjectNode body = completion(first);
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(job, body.deepCopy().put("leaseToken", "wrong"))).code);
    fail(first, true); assertTrue(claim().isNull()); assertTrue(result(job).get("detection").isNull());
    makeReady(job); assertTrue(claim("face-worker").isNull());
    register(WORKER, CAPS, List.of("JPEG")); assertTrue(claim().isNull()); register(WORKER, CAPS, List.of("PNG"));
    JsonNode second = claim(); assertNotEquals(first.get("attemptId"), second.get("attemptId"));
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(job, body)).code);
    db.execute("UPDATE job SET lease_until=? WHERE id=?", Instant.now().minusSeconds(5).toString(), job);
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(job, completion(second))).code);
    jobs.recoverExpired(); assertEquals("RETRY_WAIT", result(job).get("state").asText());
    assertEquals("EXPIRED", db.required("SELECT state FROM job_attempt WHERE id=?", second.get("attemptId").asText()).get("state"));
    makeReady(job); assertTrue(claim("face-worker").isNull()); JsonNode third = claim(); fail(third, true);
    assertEquals("FAILED", result(job).get("state").asText()); assertTrue(result(job).get("detection").isNull());
    String retry = tree(jobs.retry(job)).get("id").asText(); JsonNode active = claim(); assertEquals(retry, id(active));
    ObjectNode empty = completion(active); ((ObjectNode) empty.at("/metrics/faceDetection")).put("skippedFaces", 20).put("truncated", true).putArray("faces");
    jobs.complete(retry, empty); assertTrue(result(retry).at("/detection/faces").isEmpty());
    assertEquals(20, result(retry).at("/detection/skippedFaces").asInt());
  }

  @ParameterizedTest @ValueSource(booleans = {false, true})
  void restartRecoversRunningAndCancellationWithoutPublishingHeartbeatMesh(boolean cancel) {
    String job = create().get("jobId").asText(); JsonNode active = claim();
    jobs.heartbeat(job, credentials(active).put("stage", "FACE_LANDMARKS").put("progress", .3).set("metrics", completion(active).get("metrics")));
    if (cancel) jobs.cancel(job);
    base.jobs = base.fixture.jobs = jobs = new Jobs(db, catalog, base.fixture.store, base.fixture.recipes);
    base.detection = detection = new FaceDetection(db, catalog, jobs);
    assertEquals(cancel ? "CANCELLED" : "RETRY_WAIT", result(job).get("state").asText());
    assertTrue(result(job).get("detection").isNull());
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(job, completion(active))).code);
    makeReady(job); assertTrue(claim("face-worker").isNull());
    register(WORKER, CAPS, List.of("PNG")); if (cancel) jobs.retry(job);
    JsonNode next = claim(); jobs.complete(id(next), completion(next)); assertEquals("SUCCEEDED", result(id(next)).get("state").asText());
  }

  @Test void malformedCompletionsDoNotPublishOrChangePhotoAndCorrectedResultCanSucceed() {
    create(); JsonNode active = claim(); String job = id(active); Map<String, Object> before = snapshot(); String hash = sourceHash();
    List<Consumer<ObjectNode>> corruptions = List.of(b -> b.remove("outputs"), b -> b.putNull("outputs"), b -> b.set("outputs", Json.obj()),
        b -> ((ArrayNode) b.get("outputs")).add(Json.obj().put("role", "PREVIEW")), b -> b.remove("metrics"),
        b -> b.put("extra", true), b -> b.withObject("metrics").put("completionHash", "x"),
        b -> ((ObjectNode) b.at("/metrics/faceDetection")).put("sourceSha256", "a".repeat(64)),
        b -> ((ObjectNode) b.at("/metrics/faceDetection")).put("width", 8),
        b -> ((ObjectNode) b.at("/metrics/faceDetection")).put("skippedFaces", 19),
        b -> ((ObjectNode) b.at("/metrics/faceDetection")).put("detectorModelSha256", "b".repeat(64)),
        b -> ((ArrayNode) b.at("/metrics/faceDetection/faces/0/mesh")).remove(477));
    for (Consumer<ObjectNode> corruption : corruptions) {
      ObjectNode body = completion(active); corruption.accept(body);
      assertEquals(400, assertThrows(ApiException.class, () -> jobs.complete(job, body)).status);
      assertEquals("RUNNING", result(job).get("state").asText()); assertTrue(result(job).get("detection").isNull());
      assertEquals("RUNNING", db.required("SELECT state FROM job_attempt WHERE id=?", active.get("attemptId").asText()).get("state"));
      assertEquals(before, snapshot()); assertEquals(hash, sourceHash());
    }
    jobs.complete(job, completion(active)); assertEquals("SUCCEEDED", result(job).get("state").asText());
    assertEquals(before, snapshot()); assertEquals(hash, sourceHash());
  }

  @ParameterizedTest @ValueSource(strings = {"PENDING", "MISSING", "DIMENSIONS", "KIND", "TAMPERED", "DELETED", "HASH"})
  void sourceMutationIsRejectedAtCreateRetryAndCompletion(String problem) throws Exception {
    create(); JsonNode active = claim(); String job = id(active);
    Map<String, Object> photo = catalog.row(photoId); Path source = base.fixture.store.resolve(Catalog.s(photo, "storage_key"));
    switch (problem) {
      case "PENDING" -> db.execute("UPDATE photo_asset SET import_state='PENDING' WHERE id=?", photoId);
      case "MISSING" -> db.execute("UPDATE file_blob SET state='MISSING' WHERE id=?", photo.get("original_blob_id"));
      case "DIMENSIONS" -> db.execute("UPDATE file_blob SET width=13 WHERE id=?", photo.get("original_blob_id"));
      case "KIND" -> db.execute("UPDATE file_blob SET kind='PROXY' WHERE id=?", photo.get("original_blob_id"));
      case "TAMPERED" -> { byte[] bytes = Files.readAllBytes(source); bytes[bytes.length - 1] ^= 1; Files.write(source, bytes); }
      case "DELETED" -> Files.delete(source);
      case "HASH" -> db.execute("UPDATE file_blob SET sha256=? WHERE id=?", "b".repeat(64), photo.get("original_blob_id"));
    }
    Map<String, Object> before = snapshot();
    assertThrows(ApiException.class, () -> jobs.complete(job, completion(active))); assertTrue(result(job).get("detection").isNull());
    fail(active, false); int jobsBefore = count("job");
    assertThrows(ApiException.class, this::create); assertThrows(ApiException.class, () -> jobs.retry(job));
    assertEquals(jobsBefore, count("job")); assertEquals(before, snapshot());
  }
}

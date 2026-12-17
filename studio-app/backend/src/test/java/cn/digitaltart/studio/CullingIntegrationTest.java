package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import java.util.function.Consumer;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class CullingIntegrationTest {
  @TempDir Path temp;
  BackendIntegrationTest fixture;
  Database db;
  Catalog catalog;
  Jobs jobs;
  Culling culling;
  String project;
  List<String> photos;

  @BeforeEach void setup() throws Exception {
    fixture = new BackendIntegrationTest();
    fixture.temp = temp;
    fixture.setUp();
    db = fixture.db; catalog = fixture.catalog; jobs = fixture.jobs;
    register();
    culling = new Culling(db, catalog, jobs);
    project = tree(catalog.createProject(Json.obj().put("name", "R2测试"))).path("id").asText();
  }
  @AfterEach void close() throws Exception { fixture.close(); }
  JsonNode tree(Object value) { return Json.M.valueToTree(value); }
  void register() {
    jobs.register(Json.read("{\"workerId\":\"test-worker\",\"capabilities\":[\"INGEST\",\"PREVIEW\",\"EXPORT\",\"ANALYZE\"]}"));
  }
  void ready(int count) throws Exception {
    List<MockMultipartFile> files = new ArrayList<>();
    for (int i = 0; i < count; i++) files.add(new MockMultipartFile("files", "p" + i + ".png", "image/png", fixture.png()));
    JsonNode imported = tree(catalog.imports(project, new ArrayList<>(files), "R2样本", Json.id()));
    photos = new ArrayList<>();
    imported.path("photoIds").forEach(n -> photos.add(n.asText()));
    for (int i = 0; i < count; i++) {
      JsonNode claim = claim();
      jobs.complete(jobId(claim), fixture.completion(claim));
    }
  }
  JsonNode claim() { return tree(jobs.claim(Json.obj().put("workerId", "test-worker"))); }
  String jobId(JsonNode claim) { return claim.path("job").path("id").asText(); }
  ObjectNode request(List<String> ids) { return Json.obj().set("photoIds", tree(ids)); }
  JsonNode run() { return tree(culling.create(project, request(photos), Json.id())); }
  JsonNode getRun(JsonNode run) { return tree(culling.get(run.path("id").asText())); }
  int count(String table) { return Catalog.num(db.one("SELECT count(*) AS n FROM " + table), "n"); }
  ObjectNode analysis(JsonNode claim) {
    ObjectNode a = Json.obj().put("version", "cpu-cull-v1")
        .put("sourceSha256", claim.path("input").path("sha256").asText())
        .put("sourcePixelHash", "a".repeat(64)).put("width", 12).put("height", 8)
        .put("sampleWidth", 12).put("sampleHeight", 8).put("dHash", "0000000000000000")
        .put("meanLuma", .5).put("lumaStd", .2).put("darkFraction", .1).put("brightFraction", .1)
        .put("sharpness", 70).put("score", 80);
    ArrayNode histogram = a.putArray("histogram");
    for (int i = 0; i < 48; i++) histogram.add(1.0 / 48);
    a.putArray("flags");
    return a;
  }
  ObjectNode completion(JsonNode claim) {
    ObjectNode body = fixture.credentials(claim);
    body.putArray("outputs");
    // Match analysis.py output plus supervisor.py's mandatory completion metric.
    body.set("metrics", Json.obj().put("analysisMs", 12).put("decoderVersion", "cpu-m1")
        .put("peakRssBytes", 128L * 1024 * 1024).set("analysis", analysis(claim)));
    return body;
  }
  void succeed(JsonNode claim) { jobs.complete(jobId(claim), completion(claim)); }
  void fail(JsonNode claim, boolean retryable) {
    jobs.fail(jobId(claim), fixture.credentials(claim).put("errorCode", "ANALYSIS_FAILED").put("retryable", retryable));
  }
  ObjectNode decision(String photo, String value) { return Json.obj().put("photoId", photo).put("decision", value); }
  ObjectNode decisions(int version, ObjectNode... updates) {
    return Json.obj().put("expectedVersion", version).set("items", tree(updates));
  }

  @Test void supervisorMetricsCompleteThroughWorkerApiAndRemainIdempotent() throws Exception {
    ready(1); JsonNode run = run(), active = claim();
    LocalSecurity security = new LocalSecurity("r2-supervisor-test-token");
    MockMvc mvc = MockMvcBuilders.standaloneSetup(new WorkerController(jobs))
        .setControllerAdvice(new Errors()).addFilters(security).build();
    String endpoint = "/internal/v1/jobs/" + jobId(active);
    ObjectNode body = completion(active);
    Set<String> metricFields = new HashSet<>();
    body.path("metrics").fieldNames().forEachRemaining(metricFields::add);
    assertEquals(Set.of("analysis", "analysisMs", "decoderVersion", "peakRssBytes"), metricFields);
    long peak = body.path("metrics").path("peakRssBytes").asLong();
    ObjectNode heartbeat = fixture.credentials(active).put("stage", "ANALYSIS_READY").put("progress", .98);
    heartbeat.set("metrics", Json.obj().put("peakRssBytes", peak));
    mvc.perform(post(endpoint + "/heartbeat").header("Host", "127.0.0.1:8080")
        .header("Authorization", "Bearer r2-supervisor-test-token")
        .contentType("application/json").content(Json.str(heartbeat)))
        .andExpect(status().isOk()).andExpect(jsonPath("$.data.cancelRequested").value(false));
    assertEquals(.98, tree(jobs.job(jobId(active))).path("progress").asDouble());
    String serialized = Json.str(body);
    for (int repeat = 0; repeat < 2; repeat++)
      mvc.perform(post(endpoint + "/complete").header("Host", "127.0.0.1:8080")
          .header("Authorization", "Bearer r2-supervisor-test-token")
          .contentType("application/json").content(serialized))
          .andExpect(status().isOk()).andExpect(jsonPath("$.data.state").value("SUCCEEDED"))
          .andExpect(jsonPath("$.data.progress").value(1.0));
    assertEquals("SUCCEEDED", getRun(run).path("state").asText());
    assertEquals(1, count("photo_analysis"));
    JsonNode stored = Json.read(Catalog.s(db.required("SELECT metrics_json FROM job_attempt WHERE id=?",
        active.path("attemptId").asText()), "metrics_json"));
    assertEquals(peak, stored.path("peakRssBytes").asLong());
    assertEquals(body.path("metrics").path("analysis"), stored.path("analysis"));
    ((ObjectNode) body.path("metrics")).put("peakRssBytes", peak + 1);
    mvc.perform(post(endpoint + "/complete").header("Host", "127.0.0.1:8080")
        .header("Authorization", "Bearer r2-supervisor-test-token")
        .contentType("application/json").content(Json.str(body)))
        .andExpect(status().isConflict()).andExpect(jsonPath("$.error.code").value("STALE_ATTEMPT"));
  }

  @Test void peakRssBytesIsOptionalAndAcceptsZeroLongAndWorkerMaximum() throws Exception {
    ready(1);
    for (JsonNode peak : List.of(MissingNode.getInstance(), LongNode.valueOf(0),
        LongNode.valueOf(3L * 1024 * 1024 * 1024), LongNode.valueOf(8L * 1024 * 1024 * 1024))) {
      JsonNode run = run(), active = claim(); ObjectNode body = completion(active);
      ObjectNode metrics = (ObjectNode) body.path("metrics");
      if (peak.isMissingNode()) metrics.remove("peakRssBytes");
      else metrics.set("peakRssBytes", peak);
      // Preserve the existing optional safe timing fields too.
      metrics.put("decodeMs", 1).put("renderMs", 0).put("encodeMs", 0).put("totalMs", 12);
      jobs.complete(jobId(active), Json.read(Json.str(body)));
      assertEquals("SUCCEEDED", getRun(run).path("state").asText());
    }
    assertEquals(1, count("photo_analysis"));
  }

  @Test void invalidPeakRssBytesAndUnknownSupervisorMetricsAreRejectedAtomically() throws Exception {
    ready(1); run(); JsonNode active = claim();
    List<JsonNode> invalid = List.of(LongNode.valueOf(-1), DoubleNode.valueOf(1.0),
        DoubleNode.valueOf(.5), TextNode.valueOf("134217728"), BooleanNode.TRUE, NullNode.instance,
        Json.obj(), Json.M.createArrayNode(), LongNode.valueOf(8L * 1024 * 1024 * 1024 + 1),
        LongNode.valueOf(Long.MAX_VALUE), Json.read("9223372036854775808"),
        DoubleNode.valueOf(Double.NaN), DoubleNode.valueOf(Double.POSITIVE_INFINITY));
    for (JsonNode peak : invalid) {
      ObjectNode body = completion(active); ((ObjectNode) body.path("metrics")).set("peakRssBytes", peak);
      assertEquals(400, assertThrows(ApiException.class, () -> jobs.complete(jobId(active), body)).status);
      assertEquals(0, count("photo_analysis"));
      assertEquals("RUNNING", jobs.job(jobId(active)).get("state"));
      assertNull(db.one("SELECT analysis_id FROM culling_run_item WHERE job_id=?", jobId(active)).get("analysis_id"));
    }
    for (String unknown : List.of("peakRssByte", "metadata", "completionHash", "sourcePath")) {
      ObjectNode body = completion(active); ((ObjectNode) body.path("metrics")).put(unknown, "unexpected");
      assertEquals(400, assertThrows(ApiException.class, () -> jobs.complete(jobId(active), body)).status);
      assertEquals(0, count("photo_analysis"));
    }
    succeed(active);
  }

  @Test void atomicValidationIdempotencyOnlineCapabilityAndNoSilentCache() throws Exception {
    ready(2);
    int before = count("job");
    for (JsonNode bad : List.of(Json.obj(), request(List.of()), request(List.of(photos.get(0), photos.get(0))),
        request(Collections.nCopies(21, photos.get(0))), Json.read("{\"photoIds\":[123]}"),
        request(List.of(photos.get(0), "missing"))))
      assertThrows(ApiException.class, () -> culling.create(project, bad, Json.id()));
    assertThrows(ApiException.class, () -> culling.create(project, request(photos), null));
    assertEquals(0, count("culling_run")); assertEquals(before, count("job"));
    String other = tree(catalog.createProject(Json.obj().put("name", "别的项目"))).path("id").asText();
    assertThrows(ApiException.class, () -> culling.create(other, request(photos), Json.id()));
    db.execute("UPDATE photo_asset SET import_state='PENDING' WHERE id=?", photos.get(1));
    assertEquals("PHOTO_NOT_READY", assertThrows(ApiException.class, () -> run()).code);
    db.execute("UPDATE photo_asset SET import_state='READY' WHERE id=?", photos.get(1));
    jobs.workers.clear();
    assertEquals(503, assertThrows(ApiException.class, () -> run()).status);
    jobs.register(Json.read("{\"workerId\":\"test-worker\",\"capabilities\":[\"ANALYZE\"],\"decoders\":[\"JPEG\"]}"));
    assertEquals(503, assertThrows(ApiException.class, () -> run()).status);
    assertEquals(0, count("culling_run")); assertEquals(before, count("job"));
    register();
    String key = Json.id();
    JsonNode first = tree(culling.create(project, request(photos), key));
    jobs.workers.clear();
    assertEquals(first, tree(culling.create(project, request(photos), key)));
    assertEquals("IDEMPOTENCY_CONFLICT", assertThrows(ApiException.class,
        () -> culling.create(project, request(List.of(photos.get(1), photos.get(0))), key)).code);
    assertEquals("IDEMPOTENCY_CONFLICT", assertThrows(ApiException.class,
        () -> culling.create(other, request(photos), key)).code);
    register();
    for (int i = 0; i < 2; i++) {
      JsonNode claimed = claim();
      assertEquals(Json.read("{\"analysisVersion\":\"cpu-cull-v1\"}"), claimed.path("job").path("request"));
      assertTrue(claimed.path("job").path("revisionId").isNull());
      succeed(claimed);
    }
    assertEquals("SUCCEEDED", getRun(first).path("state").asText());
    JsonNode second = run();
    assertEquals("RUNNING", second.path("state").asText());
    assertTrue(second.path("items").get(0).path("analysis").isNull());
    assertEquals(2, count("photo_analysis"));
    for (int i = 0; i < 2; i++) succeed(claim());
    assertEquals(2, count("photo_analysis"));
    assertEquals(before + 4, count("job"));
    assertEquals(0, getRun(second).path("version").asInt());
    assertTrue(db.query("SELECT model_manifest_json FROM photo_analysis").stream().allMatch(r -> "[]".equals(r.get("model_manifest_json"))));
  }

  @Test void lateEnqueueFailureRollsBackRunAndPreviouslyEnqueuedJobs() throws Exception {
    ready(2);
    db.execute("CREATE TRIGGER reject_test_item BEFORE INSERT ON culling_run_item WHEN NEW.ordinal=1 BEGIN SELECT RAISE(ABORT,'injected failure'); END;");
    int before = count("job");
    assertThrows(IllegalStateException.class, this::run);
    assertEquals(before, count("job")); assertEquals(0, count("culling_run")); assertEquals(0, count("culling_run_item"));
  }

  @Test void fullCompletionDuplicateCompletePartialFailureRetryAndDecisionPersistence() throws Exception {
    ready(3);
    JsonNode run = run(), first = claim();
    ObjectNode body = completion(first);
    JsonNode completed = tree(jobs.complete(jobId(first), body));
    assertEquals(completed, tree(jobs.complete(jobId(first), body)));
    assertEquals(1, count("photo_analysis"));
    assertTrue(getRun(run).path("groups").isEmpty());
    ObjectNode changed = body.deepCopy();
    ((ObjectNode) changed.path("metrics")).put("analysisMs", 999);
    assertEquals(409, assertThrows(ApiException.class, () -> jobs.complete(jobId(first), changed)).status);
    JsonNode failed = claim(); fail(failed, false);
    JsonNode remaining = getRun(run).path("items");
    String queued = null;
    for (JsonNode item : remaining) if (item.path("jobState").asText().equals("QUEUED")) queued = item.path("jobId").asText();
    jobs.cancel(Objects.requireNonNull(queued));
    JsonNode partial = getRun(run);
    assertEquals("PARTIAL", partial.path("state").asText());
    assertEquals(1, partial.path("completed").asInt()); assertEquals(1, partial.path("failed").asInt());
    assertEquals(1, partial.path("cancelled").asInt()); assertEquals(1, partial.path("groups").size());
    String failedPhoto = failed.path("job").path("photoId").asText();
    JsonNode saved = tree(culling.decisions(run.path("id").asText(), decisions(0, decision(failedPhoto, "SKIP"))));
    assertEquals(1, saved.path("version").asInt());
    assertEquals(409, assertThrows(ApiException.class,
        () -> culling.decisions(run.path("id").asText(), decisions(0, decision(failedPhoto, "KEEP")))).status);
    assertThrows(ApiException.class, () -> culling.decisions(run.path("id").asText(),
        decisions(1, decision(failedPhoto, "KEEP"), decision("missing", "KEEP"))));
    assertEquals(saved, getRun(run));
    jobs.workers.clear();
    JsonNode next = tree(jobs.retry(jobId(failed)));
    assertNotEquals(jobId(failed), next.path("id").asText());
    assertEquals(Json.read("{\"analysisVersion\":\"cpu-cull-v1\"}"), next.path("request"));
    int jobCount = count("job");
    assertEquals("ALREADY_RETRIED", assertThrows(ApiException.class, () -> jobs.retry(jobId(failed))).code);
    assertEquals(jobCount, count("job"));
    assertThrows(ApiException.class, () -> jobs.retry(jobId(first)));
    assertEquals("RUNNING", getRun(run).path("state").asText()); assertTrue(getRun(run).path("groups").isEmpty());
    register(); succeed(claim());
    for (JsonNode item : getRun(run).path("items")) if (item.path("photoId").asText().equals(failedPhoto)) {
      assertEquals(next.path("id"), item.path("jobId")); assertEquals("SKIP", item.path("decision").asText());
    }
    JsonNode persisted = getRun(run);
    db.close();
    db = new Database(fixture.store); fixture.db = db;
    catalog = new Catalog(db, fixture.store, fixture.recipes);
    jobs = new Jobs(db, catalog, fixture.store, fixture.recipes);
    culling = new Culling(db, catalog, jobs);
    assertEquals(persisted, getRun(run));
    JsonNode reset = tree(culling.decisions(run.path("id").asText(), decisions(1, decision(failedPhoto, "UNREVIEWED"))));
    assertEquals(2, reset.path("version").asInt());
    assertEquals(0, Catalog.num(db.one("SELECT sum(favorite)+sum(rating) AS n FROM photo_organization"), "n"));
    db.validate();
  }

  @Test void cancelRejectsCompletionAndExpiredLeaseRetriesWithoutPublishingAnalysis() throws Exception {
    ready(1);
    JsonNode run = run(), current = claim();
    jobs.cancel(jobId(current));
    assertEquals("CANCEL_REQUESTED", assertThrows(ApiException.class, () -> succeed(current)).code);
    assertEquals(0, count("photo_analysis"));
    assertTrue(tree(jobs.heartbeat(jobId(current), fixture.credentials(current).put("stage", "ANALYZE").put("progress", .4))).path("cancelRequested").asBoolean());
    jobs.cancelled(jobId(current), fixture.credentials(current));
    assertEquals("CANCELLED", getRun(run).path("state").asText());
    JsonNode retried = tree(jobs.retry(jobId(current))), active = claim();
    assertEquals(retried.path("id").asText(), jobId(active));
    db.execute("UPDATE job SET lease_until=? WHERE id=?", Instant.now().minusSeconds(60).toString(), jobId(active));
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> succeed(active)).code);
    jobs.recoverExpired();
    assertEquals("RETRY_WAIT", jobs.job(jobId(active)).get("state"));
    db.execute("UPDATE job SET not_before=NULL WHERE id=?", jobId(active));
    JsonNode replacement = claim();
    assertNotEquals(active.path("attemptId"), replacement.path("attemptId"));
    assertThrows(ApiException.class, () -> succeed(active));
    succeed(replacement);
    assertEquals("SUCCEEDED", getRun(run).path("state").asText()); assertEquals(1, count("photo_analysis"));
  }

  @Test void automaticRetryAndAllFailureState() throws Exception {
    ready(1);
    JsonNode run = run();
    for (int attempt = 1; attempt <= 3; attempt++) {
      JsonNode active = claim(); fail(active, true);
      assertEquals(attempt < 3 ? "RUNNING" : "FAILED", getRun(run).path("state").asText());
      db.execute("UPDATE job SET not_before=NULL WHERE id=?", jobId(active));
    }
    assertTrue(getRun(run).path("groups").isEmpty()); assertEquals(0, count("photo_analysis"));
    assertEquals(3, Catalog.num(db.one("SELECT count(*) AS n FROM job_attempt WHERE job_id=?", run.path("items").get(0).path("jobId").asText()), "n"));
  }

  @Test void strictAnalysisRejectsMalformedFieldsAndChangedSourceAtomically() throws Exception {
    ready(1); run(); JsonNode active = claim();
    List<Consumer<ObjectNode>> corrupt = new ArrayList<>();
    for (String name : CullingAnalysis.FIELDS) corrupt.add(a -> a.remove(name));
    for (String name : List.of("meanLuma", "lumaStd", "darkFraction", "brightFraction", "sharpness", "score")) {
      corrupt.add(a -> a.put(name, "0.5")); corrupt.add(a -> a.put(name, -1));
      corrupt.add(a -> a.put(name, 101)); corrupt.add(a -> a.put(name, Double.NaN));
      corrupt.add(a -> a.put(name, Double.POSITIVE_INFINITY));
    }
    corrupt.add(a -> a.put("version", "other")); corrupt.add(a -> a.put("sourceSha256", "b".repeat(64)));
    corrupt.add(a -> a.put("sourcePixelHash", "g".repeat(64))); corrupt.add(a -> a.put("dHash", "0".repeat(15)));
    corrupt.add(a -> a.put("width", 8)); corrupt.add(a -> a.put("height", 12));
    corrupt.add(a -> a.put("width", 12.0)); corrupt.add(a -> a.put("width", 2147483648L));
    corrupt.add(a -> a.put("sampleWidth", 513)); corrupt.add(a -> a.put("sampleHeight", 9));
    corrupt.add(a -> a.put("sampleWidth", 0)); corrupt.add(a -> a.put("sampleHeight", 2.5));
    corrupt.add(a -> a.put("path", "private")); corrupt.add(a -> a.putNull("histogram"));
    corrupt.add(a -> a.putArray("histogram").add(1));
    corrupt.add(a -> ((ArrayNode) a.path("histogram")).set(0, DoubleNode.valueOf(Double.NaN)));
    corrupt.add(a -> { ArrayNode h = (ArrayNode) a.path("histogram"); for (int i = 0; i < 48; i++) h.set(i, DoubleNode.valueOf(i < 16 ? 1.0/16 : 0)); });
    corrupt.add(a -> a.putArray("flags").add("FACE")); corrupt.add(a -> a.putArray("flags").add(1));
    corrupt.add(a -> a.putArray("flags").add("DARK").add("DARK")); corrupt.add(a -> a.put("flags", "DARK"));
    corrupt.add(a -> a.put("darkFraction", .8).put("brightFraction", .8));
    for (Consumer<ObjectNode> mutation : corrupt) {
      ObjectNode body = completion(active); mutation.accept((ObjectNode) body.path("metrics").path("analysis"));
      assertEquals(400, assertThrows(ApiException.class, () -> jobs.complete(jobId(active), body)).status);
      assertEquals(0, count("photo_analysis"));
      assertEquals("RUNNING", jobs.job(jobId(active)).get("state"));
    }
    for (String field : List.of("analysisMs", "decoderVersion")) {
      ObjectNode body = completion(active); ((ObjectNode) body.path("metrics")).remove(field);
      assertThrows(ApiException.class, () -> jobs.complete(jobId(active), body));
    }
    ObjectNode withOutput = completion(active); withOutput.putArray("outputs").add(Json.obj());
    assertThrows(ApiException.class, () -> jobs.complete(jobId(active), withOutput));
    ObjectNode wrongToken = completion(active).put("leaseToken", "forged");
    assertEquals("STALE_ATTEMPT", assertThrows(ApiException.class, () -> jobs.complete(jobId(active), wrongToken)).code);
    Path source = fixture.store.resolve(active.path("input").path("storageKey").asText());
    byte[] original = Files.readAllBytes(source), changed = original.clone(); changed[changed.length-1] ^= 1;
    Files.write(source, changed);
    assertThrows(ApiException.class, () -> succeed(active)); assertEquals(0, count("photo_analysis"));
    Files.write(source, original); succeed(active);
    assertEquals(active.path("input").path("sha256").asText(), fixture.store.hash(source));
  }

  @Test void httpEnvelopeCapabilitiesStatusAndDecisionConflict() throws Exception {
    ready(1);
    LocalSecurity security = new LocalSecurity("r2-test-token");
    MockMvc mvc = MockMvcBuilders.standaloneSetup(new CullingController(culling),
        new ApiController(catalog, jobs, security, db, fixture.store))
        .setControllerAdvice(new Errors()).addFilters(security).build();
    String host = "127.0.0.1:8080", key = Json.id();
    mvc.perform(get("/api/v1/system/health").header("Host", host)).andExpect(status().isOk())
        .andExpect(jsonPath("$.data.databaseVersion").value(4));
    mvc.perform(get("/api/v1/system/capabilities").header("Host", host)).andExpect(status().isOk())
        .andExpect(jsonPath("$.data.tools[?(@.toolId == 'LOCAL_CULLING')].availability").value("READY"))
        .andExpect(jsonPath("$.data.tools[?(@.toolId == 'LOCAL_CULLING')].implementationState").value("IMPLEMENTED"));
    mvc.perform(post("/api/v1/projects/" + project + "/culling-runs").header("Host", host)
        .header("Idempotency-Key", key).contentType("application/json").content(Json.str(request(photos))))
        .andExpect(status().isForbidden());
    mvc.perform(post("/api/v1/projects/" + project + "/culling-runs").header("Host", host)
        .header("X-Studio-Nonce", security.nonce).contentType("application/json").content(Json.str(request(photos))))
        .andExpect(status().isBadRequest());
    byte[] response = mvc.perform(post("/api/v1/projects/" + project + "/culling-runs").header("Host", host)
        .header("X-Studio-Nonce", security.nonce).header("Idempotency-Key", key)
        .contentType("application/json").content(Json.str(request(photos))))
        .andExpect(status().isCreated()).andExpect(header().string("Cache-Control", "no-store"))
        .andExpect(jsonPath("$.requestId").isNotEmpty()).andExpect(jsonPath("$.data.state").value("RUNNING"))
        .andReturn().getResponse().getContentAsByteArray();
    String run = Json.M.readTree(response).path("data").path("id").asText();
    mvc.perform(get("/api/v1/culling-runs/"+run).header("Host",host)).andExpect(status().isOk());
    mvc.perform(get("/api/v1/projects/"+project+"/culling-runs").header("Host",host))
        .andExpect(status().isOk()).andExpect(jsonPath("$.data.items[0].id").value(run));
    ObjectNode patch = decisions(0, decision(photos.get(0), "KEEP"));
    mvc.perform(patch("/api/v1/culling-runs/"+run+"/decisions").header("Host",host)
        .header("X-Studio-Nonce",security.nonce).contentType("application/json").content(Json.str(patch)))
        .andExpect(status().isOk()).andExpect(jsonPath("$.data.version").value(1));
    mvc.perform(patch("/api/v1/culling-runs/"+run+"/decisions").header("Host",host)
        .header("X-Studio-Nonce",security.nonce).contentType("application/json").content(Json.str(patch)))
        .andExpect(status().isConflict()).andExpect(jsonPath("$.error.code").value("VERSION_CONFLICT"));
    jobs.workers.clear();
    mvc.perform(get("/api/v1/system/capabilities").header("Host", host))
        .andExpect(jsonPath("$.data.tools[?(@.toolId == 'LOCAL_CULLING')].availability").value("NOT_CONFIGURED"));
  }

  @Test void databaseRelationsRejectCrossPhotoProjectJobAndAnalysis() throws Exception {
    ready(2); JsonNode run = run();
    String rid = run.path("id").asText(), first = photos.get(0), second = photos.get(1);
    String other = tree(catalog.createProject(Json.obj().put("name", "other"))).path("id").asText();
    assertThrows(IllegalStateException.class, () -> db.execute("UPDATE culling_run_item SET project_id=? WHERE run_id=?", other, rid));
    assertThrows(IllegalStateException.class, () -> db.execute("UPDATE culling_run_item SET photo_id=? WHERE run_id=? AND photo_id=?", second, rid, first));
    String wrong = catalog.enqueue(project, second, null, "ANALYZE", Json.obj().put("analysisVersion", "cpu-cull-v1"), 0);
    assertThrows(IllegalStateException.class, () -> db.execute("UPDATE culling_run_item SET job_id=? WHERE run_id=? AND photo_id=?", wrong, rid, first));
    String preview = catalog.enqueue(project, first, Catalog.s(catalog.row(first), "current_revision_id"), "PREVIEW", Json.obj(), 0);
    assertThrows(IllegalStateException.class, () -> db.execute("UPDATE culling_run_item SET job_id=? WHERE run_id=? AND photo_id=?", preview, rid, first));
    db.execute("INSERT INTO photo_analysis VALUES('foreign-analysis',?,?,?,'[]','{}','now')", second, "f".repeat(64), "cpu-cull-v1");
    assertThrows(IllegalStateException.class, () -> db.execute("UPDATE culling_run_item SET analysis_id='foreign-analysis' WHERE run_id=? AND photo_id=?", rid, first));
    db.validate();
  }

  @Test void recentRunsAreLimitedToTwentyAndDecisionsValidateEntireBatch() throws Exception {
    ready(1);
    JsonNode last = null;
    for (int i=0;i<22;i++) last = run();
    JsonNode list = tree(culling.list(project)).path("items");
    assertEquals(20, list.size());
    String id = last.path("id").asText();
    for (JsonNode body : List.of(Json.obj(), Json.read("{\"expectedVersion\":0,\"items\":[]}"),
        decisions(0, decision(photos.get(0), "KEEP"), decision(photos.get(0), "SKIP")),
        decisions(0, decision(photos.get(0), "DELETE")), decisions(-1, decision(photos.get(0), "KEEP"))))
      assertThrows(ApiException.class, () -> culling.decisions(id, body));
    assertEquals(0, tree(culling.get(id)).path("version").asInt());
  }

  @Test void originalProxySurvivesEditedFormalPreview() throws Exception {
    ready(1); String photo = photos.get(0);
    JsonNode original = tree(catalog.photo(photo));
    String proxy = original.path("previewArtifactId").asText();
    ObjectNode recipe = (ObjectNode) original.path("currentRevision").path("recipe").deepCopy();
    ((ObjectNode) recipe.path("colorNodes").get(0).path("params")).put("exposureEv", 1.0);
    JsonNode saved = tree(catalog.saveRevision(photo, Json.obj().put("parentId", original.path("currentRevisionId").asText())
        .put("label", "编辑版本").set("recipe", recipe), original.path("version").asText()));
    catalog.preview(photo, Json.obj().put("revisionId", saved.path("revision").path("id").asText()), null, false);
    JsonNode previewClaim = claim(); jobs.complete(jobId(previewClaim), fixture.completion(previewClaim));
    assertNotEquals(proxy, tree(catalog.photo(photo)).path("previewArtifactId").asText());
    JsonNode run = run();
    assertEquals(proxy, run.path("items").get(0).path("previewArtifactId").asText());
    JsonNode active = claim(); assertTrue(active.path("job").path("revisionId").isNull());
    succeed(active);
    assertEquals(proxy, getRun(run).path("items").get(0).path("previewArtifactId").asText());
  }
}


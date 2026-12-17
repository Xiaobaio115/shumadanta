package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Production HTTP/Jackson/SQLite with fixture ingest. Does not claim to render R9 worker pixels. */
class R9FaceProtectionIntegrationTest {
  @TempDir Path temp;
  R5ReshapeIntegrationTest http;
  @BeforeEach void open() throws Exception { http = new R5ReshapeIntegrationTest(); http.temp = temp; http.open(); }
  @AfterEach void close() { if (http != null) http.close(); }
  Jobs jobs() { return http.context.getBean(Jobs.class); }
  ObjectNode edits(JsonNode photo) {
    ObjectNode r = (ObjectNode) photo.at("/currentRevision/recipe").deepCopy();
    r.putArray("localAdjustments").add(R9RecipeTest.layer("LOCAL_RETOUCH"));
    return r;
  }
  void register(String id, List<String> caps, String... decoders) throws Exception {
    ObjectNode body = Json.obj().put("workerId", id);
    body.set("capabilities", Json.M.valueToTree(caps)); body.set("decoders", Json.M.valueToTree(decoders));
    http.worker("workers/register", body);
  }
  void protectedWorker() throws Exception { register("r9", List.of("PREVIEW", "EXPORT", "FACE_PROTECTION"), "PNG", "JPEG", "RAW"); }
  JsonNode claim(String worker) throws Exception { return http.worker("jobs/claim", Json.obj().put("workerId", worker)); }
  JsonNode capability() throws Exception {
    for (JsonNode tool : http.get("system/capabilities").get("tools")) if (tool.get("toolId").asText().equals("FACE_PROTECTION")) return tool;
    return fail("FACE_PROTECTION capability missing");
  }
  ObjectNode exportBody(JsonNode photo, String format) {
    ObjectNode b = Json.obj().put("projectId", photo.get("projectId").asText());
    b.putArray("items").add(Json.obj().put("photoId", photo.get("id").asText()).put("revisionId", photo.get("currentRevisionId").asText()));
    b.putObject("options").put("format", format); return b;
  }
  JsonNode draft(JsonNode photo, JsonNode recipe, String quality) throws Exception {
    return http.send("POST", "/api/v1/photos/" + photo.get("id").asText() + "/draft-previews",
        http.body(photo, recipe, true).put("previewQuality", quality), photo.get("version").asText(), 202);
  }
  JsonNode formal(JsonNode photo) throws Exception {
    return http.send("POST", "/api/v1/photos/" + photo.get("id").asText() + "/previews",
        Json.obj().put("revisionId", photo.get("currentRevisionId").asText()).put("maxEdge", 800), null, 202);
  }
  String createJob(JsonNode photo, String type) throws Exception {
    return type.equals("PREVIEW") ? formal(photo).get("jobId").asText()
        : http.send("POST", "/api/v1/export-batches", exportBody(photo, "PNG"), null, 202).at("/items/0/jobId").asText();
  }
  Object createJobDirect(JsonNode photo, String type) {
    Catalog catalog = http.context.getBean(Catalog.class);
    return type.equals("PREVIEW")
        ? catalog.preview(photo.get("id").asText(), Json.obj().put("revisionId", photo.get("currentRevisionId").asText()), null, false)
        : catalog.exportBatch(exportBody(photo, "PNG"), Json.id());
  }
  void unavailable(String route, JsonNode body, String version) throws Exception {
    var response = http.raw("POST", "/api/v1/" + route, Json.str(body).getBytes(StandardCharsets.UTF_8), "application/json", version);
    assertEquals(503, response.status(), response.json().toString());
    assertEquals("FACE_PROTECTION_UNAVAILABLE", response.json().at("/error/code").asText());
    assertTrue(response.json().at("/error/message").asText().contains("FACE_PROTECTION"));
  }
  JsonNode cancel(String id) throws Exception { return http.send("POST", "/api/v1/jobs/" + id + "/cancel", Json.obj(), null, 200); }
  JsonNode retry(String id) throws Exception { return http.send("POST", "/api/v1/jobs/" + id + "/retry", Json.obj(), null, 202); }
  ObjectNode credentials(JsonNode claim) { return Json.obj().put("attemptId", claim.get("attemptId").asText()).put("leaseToken", claim.get("leaseToken").asText()); }
  void finishCancelled(JsonNode claimed) throws Exception {
    String id = claimed.at("/job/id").asText(); cancel(id);
    http.worker("jobs/" + id + "/cancelled", credentials(claimed));
  }

  @Test
  void capabilityRequiresOneLiveWorkerWithBothTasksAndProtection() throws Exception {
    assertEquals("NOT_CONFIGURED", capability().get("availability").asText());
    register("legacy", List.of("PREVIEW", "EXPORT"), "PNG");
    register("preview", List.of("PREVIEW", "FACE_PROTECTION"), "PNG");
    register("export", List.of("EXPORT", "FACE_PROTECTION"), "PNG");
    assertEquals("NOT_CONFIGURED", capability().get("availability").asText());
    protectedWorker(); JsonNode cap = capability();
    assertEquals("READY", cap.get("availability").asText()); assertEquals("IMPLEMENTED", cap.get("implementationState").asText());
    assertEquals(Json.read("[2]"), cap.get("supportedRecipeVersions")); assertEquals(Json.read("[\"CPU\"]"), cap.get("executorKinds"));
    assertTrue(cap.get("reason").asText().contains("近似"));
    WorkerRegistry.Worker w = jobs().workers.get("r9");
    jobs().workers.put("r9", new WorkerRegistry.Worker(w.capabilities(), w.runtime(), w.decoders(), Instant.now().minusSeconds(40)));
    assertEquals("NOT_CONFIGURED", capability().get("availability").asText());
    for (JsonNode tool : http.get("system/capabilities").get("tools"))
      if (Set.of("AI_BEAUTIFY", "AI_BACKGROUND", "AI_ERASE", "LAYERS", "TILES_100").contains(tool.get("toolId").asText()))
        assertEquals("BLOCKED", tool.get("availability").asText());
  }

  @Test
  void oldWorkerCanSaveButCannotCreateAnyProtectedPreviewOrExportIncludingDisabledZeroMasks() throws Exception {
    JsonNode initial = http.readyPhoto(); ObjectNode r = edits(initial);
    ((ObjectNode) r.at("/localAdjustments/0")).put("enabled", false);
    ((ObjectNode) r.at(R9RecipeTest.MASK)).put("protection", 0);
    for (JsonNode f : r.at(R9RecipeTest.MASK + "/features")) ((ObjectNode) f).put("enabled", false);
    r.putObject("background").put("mode", "TRANSPARENT").put("foregroundMaskId", "protected").putNull("backgroundBlobId");
    JsonNode photo = http.save(initial, r).get("photo"); String id = photo.get("id").asText();
    Map<String, Object> before = http.snapshot(id);
    for (String quality : List.of("EXACT", "FAST")) {
      unavailable("photos/" + id + "/previews", Json.obj().put("revisionId", photo.get("currentRevisionId").asText()).put("previewQuality", quality), null);
      unavailable("photos/" + id + "/draft-previews", http.body(photo, r, true).put("previewQuality", quality), photo.get("version").asText());
    }
    for (String format : List.of("PNG", "JPEG")) unavailable("export-batches", exportBody(photo, format), null);
    assertEquals(before, http.snapshot(id)); assertTrue(claim(R5ReshapeIntegrationTest.WORKER).isNull());
    jobs().workers.clear(); unavailable("photos/" + id + "/previews", Json.obj().put("revisionId", photo.get("currentRevisionId").asText()), null);
    assertEquals(before, http.snapshot(id));
  }

  @ParameterizedTest
  @ValueSource(strings = {"PREVIEW", "EXPORT"})
  void createAndClaimRequireTaskProtectionAndOriginalDecoderOnTheSameWorker(String type) throws Exception {
    JsonNode initial = http.readyPhoto(), photo = http.save(initial, edits(initial)).get("photo");
    String id = photo.get("id").asText(); jobs().workers.clear();
    for (String decoder : List.of("PNG", "JPEG", "RAW")) {
      // Metadata-only format fixtures exercise routing, not decoding or pixel correctness.
      http.db.execute("UPDATE photo_asset SET metadata_json=? WHERE id=?", Json.str(Json.obj().put("format", decoder).put("isRaw", decoder.equals("RAW"))), id);
      jobs().workers.clear();
      register("legacy", List.of(type), decoder);
      register("wrong-format", List.of(type, "FACE_PROTECTION"), decoder.equals("PNG") ? "JPEG" : "PNG");
      register("wrong-task", List.of(type.equals("PREVIEW") ? "EXPORT" : "PREVIEW", "FACE_PROTECTION"), decoder);
      Map<String, Object> before = http.snapshot(id);
      ApiException e = assertThrows(ApiException.class, () -> {
        Catalog catalog = http.context.getBean(Catalog.class);
        if (type.equals("PREVIEW")) catalog.preview(id, Json.obj().put("revisionId", photo.get("currentRevisionId").asText()), null, false);
        else catalog.exportBatch(exportBody(photo, "JPEG"), Json.id());
      });
      assertEquals("FACE_PROTECTION_UNAVAILABLE", e.code); assertEquals(before, http.snapshot(id));
      register("right", List.of(type, "FACE_PROTECTION"), decoder);
      WorkerRegistry.Worker ready = jobs().workers.get("right");
      jobs().workers.put("right", new WorkerRegistry.Worker(ready.capabilities(), ready.runtime(), ready.decoders(), Instant.now().minusSeconds(40)));
      assertThrows(ApiException.class, () -> createJobDirect(photo, type));
      assertEquals(before, http.snapshot(id));
      register("right", List.of(type, "FACE_PROTECTION"), decoder);
      String job = createJob(photo, type);
      register("right", List.of(type), decoder); assertTrue(claim("right").isNull());
      register("right", List.of(type, "FACE_PROTECTION"), decoder);
      assertTrue(claim("legacy").isNull()); assertTrue(claim("wrong-format").isNull()); assertTrue(claim("wrong-task").isNull());
      JsonNode claimed = claim("right"); assertEquals(job, claimed.at("/job/id").asText()); finishCancelled(claimed);
    }
  }

  @Test
  void invalidSaveDraftAndRawJsonLeaveHistoryJobsBatchesAndSourceUnchanged() throws Exception {
    JsonNode photo = http.readyPhoto(); String id = photo.get("id").asText(); Map<String, Object> before = http.snapshot(id);
    for (boolean draft : List.of(false, true)) {
      String route = "/api/v1/photos/" + id + (draft ? "/draft-previews" : "/revisions");
      List<String> invalid = new ArrayList<>();
      for (String pointer : List.of(R9RecipeTest.MASK + "/version", R9RecipeTest.MASK + "/protection", R9RecipeTest.MASK + "/features/2/rx")) {
        ObjectNode r = edits(photo); R3RecipeTest.replace(r, pointer, BooleanNode.TRUE); invalid.add(Json.str(http.body(photo, r, draft)));
      }
      String valid = Json.str(http.body(photo, edits(photo), draft));
      invalid.add(valid.replace("\"protection\":1", "\"protection\":1e999"));
      invalid.add(valid.replace("\"protection\":1", "\"protection\":NaN"));
      invalid.add(valid.replace("\"protection\":1", "\"protection\":1,\"protection\":0"));
      invalid.add(valid + " {}");
      for (String body : invalid) {
        assertNotEquals(valid, body);
        var response = http.raw("POST", route, body.getBytes(StandardCharsets.UTF_8), "application/json", photo.get("version").asText());
        assertEquals(400, response.status(), response.json().toString()); assertEquals(before, http.snapshot(id));
      }
    }
  }

  @Test
  void savedDraftHistoryRestartAndPngJpegBatchesKeepFrozenFeaturesAndRecipeHashes() throws Exception {
    JsonNode initial = http.readyPhoto(); protectedWorker(); ObjectNode r = edits(initial);
    ((ObjectNode) r.at(R9RecipeTest.MASK + "/features/1")).put("angle", 37).put("enabled", false);
    r.putObject("background").put("mode", "SOLID").put("foregroundMaskId", "protected").putNull("backgroundBlobId").put("color", "#aBc123");
    JsonNode saved = http.save(initial, r), photo = saved.get("photo"), frozen = saved.at("/revision/recipe");
    String id = photo.get("id").asText(), revision = photo.get("currentRevisionId").asText();
    assertEquals(Json.hash(Json.canonical(frozen)), saved.at("/revision/recipeHash").asText());
    JsonNode draft = draft(photo, r, "EXACT"), formal = formal(photo), fast = draft(photo, r, "FAST");
    assertEquals(draft.get("renderKey"), formal.get("renderKey")); assertNotEquals(draft.get("renderKey"), fast.get("renderKey"));
    Map<String, JsonNode> requests = new LinkedHashMap<>();
    for (JsonNode result : List.of(draft, formal, fast)) { String job = result.get("jobId").asText(); requests.put(job, http.get("jobs/" + job).get("request")); }
    for (String format : List.of("PNG", "JPEG")) {
      String job = http.send("POST", "/api/v1/export-batches", exportBody(photo, format), null, 202).at("/items/0/jobId").asText();
      requests.put(job, http.get("jobs/" + job).get("request"));
    }
    for (JsonNode request : requests.values()) assertEquals(frozen, request.get("recipe"));
    ((ObjectNode) r.at(R9RecipeTest.MASK)).put("protection", .25);
    ((ObjectNode) r.at(R9RecipeTest.MASK + "/features/0")).put("rx", .5);
    JsonNode later = http.save(photo, r).get("photo");
    http.close(); http.open();
    assertEquals(later.get("currentRevisionId"), http.get("photos/" + id).get("currentRevisionId"));
    assertEquals(frozen, http.move(http.get("photos/" + id), revision).at("/currentRevision/recipe"));
    assertEquals(.25, http.move(http.get("photos/" + id), later.get("currentRevisionId").asText()).at("/currentRevision/recipe/localAdjustments/0/mask/protection").asDouble());
    assertEquals(3, http.get("photos/" + id + "/revisions").get("items").size());
    register("legacy", List.of("PREVIEW", "EXPORT"), "PNG"); assertTrue(claim("legacy").isNull());
    protectedWorker();
    for (int i = 0; i < requests.size(); i++) {
      JsonNode c = claim("r9"); assertEquals(requests.get(c.at("/job/id").asText()), c.at("/job/request")); finishCancelled(c);
    }
    for (var entry : requests.entrySet()) assertEquals(entry.getValue(), http.get("jobs/" + entry.getKey()).get("request"));
    http.db.validate();
  }

  @Test
  void eachHoleFieldAndOuterTransformChangesRenderKeyWithoutMovingLocalFeatureCoordinates() throws Exception {
    JsonNode photo = http.readyPhoto(); protectedWorker(); ObjectNode r = edits(photo);
    Set<String> keys = new HashSet<>(); keys.add(draft(photo, r, "EXACT").get("renderKey").asText());
    for (String field : List.of("x", "y", "rx", "ry", "angle", "enabled")) {
      ObjectNode changed = r.deepCopy(), hole = (ObjectNode) changed.at(R9RecipeTest.MASK + "/features/0");
      if (field.equals("enabled")) hole.put(field, false); else hole.put(field, field.equals("angle") ? 15 : .41);
      assertTrue(keys.add(draft(photo, changed, "EXACT").get("renderKey").asText()), field);
    }
    ObjectNode moved = r.deepCopy(); ((ObjectNode) moved.at(R9RecipeTest.MASK)).put("x1", .3).put("x2", .9).put("protection", .5);
    assertTrue(keys.add(draft(photo, moved, "EXACT").get("renderKey").asText()));
    assertEquals(r.at(R9RecipeTest.MASK + "/features"), moved.at(R9RecipeTest.MASK + "/features"));
    assertEquals(1, http.get("photos/" + photo.get("id").asText() + "/revisions").get("items").size());
  }

  @ParameterizedTest
  @ValueSource(strings = {"PREVIEW", "EXPORT"})
  void cancelAndManualRetryRequireCapabilityAndKeepFrozenRequestAndExportItem(String type) throws Exception {
    JsonNode initial = http.readyPhoto(); protectedWorker(); JsonNode photo = http.save(initial, edits(initial)).get("photo");
    String id = createJob(photo, type); JsonNode original = http.get("jobs/" + id).get("request"); cancel(id);
    jobs().workers.remove("r9"); Map<String, Object> before = http.snapshot(photo.get("id").asText());
    unavailable("jobs/" + id + "/retry", Json.obj(), null); assertEquals(before, http.snapshot(photo.get("id").asText()));
    protectedWorker(); JsonNode retried = retry(id); String next = retried.get("id").asText();
    assertEquals(original.get("recipe"), retried.at("/request/recipe")); assertEquals(id, retried.at("/request/retryOf").asText());
    assertTrue(claim(R5ReshapeIntegrationTest.WORKER).isNull());
    if (type.equals("EXPORT")) assertEquals(next, http.db.one("SELECT job_id FROM export_item WHERE batch_id=?", original.get("batchId").asText()).get("job_id"));
    JsonNode active = claim("r9"); assertEquals(next, active.at("/job/id").asText());
    http.worker("jobs/" + next + "/fail", credentials(active).put("errorCode", "TEST_FAILURE").put("retryable", false));
    jobs().workers.remove("r9"); unavailable("jobs/" + next + "/retry", Json.obj(), null);
    protectedWorker(); String failedRetry = retry(next).get("id").asText();
    assertTrue(claim(R5ReshapeIntegrationTest.WORKER).isNull()); assertEquals(failedRetry, claim("r9").at("/job/id").asText());
  }

  @ParameterizedTest
  @ValueSource(strings = {"PREVIEW", "EXPORT"})
  void automaticRetryLeaseRecoveryAndRunningCancellationNeverFallBackToOldWorker(String type) throws Exception {
    JsonNode initial = http.readyPhoto(); protectedWorker(); JsonNode photo = http.save(initial, edits(initial)).get("photo");
    String id = createJob(photo, type); JsonNode first = claim("r9"), frozen = first.at("/job/request");
    http.worker("jobs/" + id + "/fail", credentials(first).put("errorCode", "TRANSIENT_TEST").put("retryable", true));
    assertEquals("RETRY_WAIT", http.get("jobs/" + id).get("state").asText());
    http.db.execute("UPDATE job SET not_before=NULL WHERE id=?", id); jobs().workers.remove("r9");
    assertTrue(claim(R5ReshapeIntegrationTest.WORKER).isNull()); protectedWorker(); JsonNode second = claim("r9");
    assertEquals(frozen, second.at("/job/request")); assertNotEquals(first.get("attemptId"), second.get("attemptId"));
    http.db.execute("UPDATE job SET lease_until=? WHERE id=?", Instant.now().minusSeconds(60).toString(), id); jobs().recoverExpired();
    http.db.execute("UPDATE job SET not_before=NULL WHERE id=?", id);
    assertTrue(claim(R5ReshapeIntegrationTest.WORKER).isNull()); JsonNode third = claim("r9"); assertEquals(frozen, third.at("/job/request"));
    assertEquals("CANCEL_REQUESTED", cancel(id).get("state").asText());
    http.worker("jobs/" + id + "/cancelled", credentials(third)); assertEquals("CANCELLED", http.get("jobs/" + id).get("state").asText());
    assertTrue(claim(R5ReshapeIntegrationTest.WORKER).isNull());
    assertEquals(3, http.db.query("SELECT * FROM job_attempt WHERE job_id=?", id).size());
  }

  @Test
  void mixedBatchRollsBackEarlierLegacyItemsWhenProtectedItemLacksCapability() throws Exception {
    JsonNode initial = http.readyPhoto(), protectedPhoto = http.save(initial, edits(initial)).get("photo");
    String id = initial.get("id").asText(), copy = Json.id();
    // A second photo sharing the imported original is a DB fixture for a mixed-version batch.
    http.db.execute("INSERT INTO photo_asset(id,project_id,original_blob_id,display_name,import_state,metadata_json,current_revision_id,version,created_at) SELECT ?,project_id,original_blob_id,'legacy-copy.png',import_state,metadata_json,NULL,1,created_at FROM photo_asset WHERE id=?", copy, id);
    http.db.execute("INSERT INTO photo_organization(photo_id) VALUES(?)", copy);
    Catalog catalog = http.context.getBean(Catalog.class);
    String legacyRevision = catalog.insertRevision(copy, null, new Recipe().defaults(copy, catalog.row(copy).get("sha256").toString(), 1), "legacy");
    http.db.execute("UPDATE photo_asset SET current_revision_id=? WHERE id=?", legacyRevision, copy);
    ObjectNode batch = exportBody(protectedPhoto, "PNG");
    ArrayNode items = batch.putArray("items"); items.add(Json.obj().put("photoId", copy).put("revisionId", legacyRevision));
    items.add(Json.obj().put("photoId", id).put("revisionId", protectedPhoto.get("currentRevisionId").asText()));
    Map<String, Object> before = http.snapshot(id); unavailable("export-batches", batch, null); assertEquals(before, http.snapshot(id));
    protectedWorker(); JsonNode created = http.send("POST", "/api/v1/export-batches", batch, null, 202);
    assertEquals(2, created.get("items").size());
    JsonNode legacy = claim(R5ReshapeIntegrationTest.WORKER); assertEquals(copy, legacy.at("/job/photoId").asText()); finishCancelled(legacy);
    assertTrue(claim(R5ReshapeIntegrationTest.WORKER).isNull()); assertEquals(id, claim("r9").at("/job/photoId").asText());
  }

  @Test
  void idempotentBatchReplayReturnsExistingSnapshotAndStillBlocksOldWorker() throws Exception {
    JsonNode initial = http.readyPhoto(); protectedWorker(); JsonNode photo = http.save(initial, edits(initial)).get("photo");
    Catalog catalog = http.context.getBean(Catalog.class); ObjectNode body = exportBody(photo, "JPEG");
    JsonNode batch = Json.M.valueToTree(catalog.exportBatch(body, "r9-replay"));
    String job = batch.at("/items/0/jobId").asText(); JsonNode request = http.get("jobs/" + job).get("request");
    jobs().workers.remove("r9"); Map<String, Object> before = http.snapshot(photo.get("id").asText());
    assertEquals(batch, Json.M.valueToTree(catalog.exportBatch(body, "r9-replay")));
    assertEquals(before, http.snapshot(photo.get("id").asText())); assertTrue(claim(R5ReshapeIntegrationTest.WORKER).isNull());
    protectedWorker(); JsonNode c = claim("r9"); assertEquals(job, c.at("/job/id").asText()); assertEquals(request, c.at("/job/request"));
  }

  @Test
  void legacyRecipeStillCreatesAndRetriesWithoutProtectionAndAnalyzeIgnoresSavedMask() throws Exception {
    JsonNode initial = http.readyPhoto(); ObjectNode legacyRecipe = edits(initial);
    ObjectNode m = (ObjectNode) legacyRecipe.at(R9RecipeTest.MASK); m.put("kind", "RADIAL"); m.remove(List.of("version", "protection", "features"));
    JsonNode legacy = http.save(initial, legacyRecipe).get("photo");
    for (String type : List.of("PREVIEW", "EXPORT")) {
      String id = createJob(legacy, type); cancel(id); String next = retry(id).get("id").asText();
      JsonNode c = claim(R5ReshapeIntegrationTest.WORKER); assertEquals(next, c.at("/job/id").asText());
      assertEquals("RADIAL", c.at("/job/request/recipe/localAdjustments/0/mask/kind").asText()); finishCancelled(c);
    }
    JsonNode protectedPhoto = http.save(legacy, edits(legacy)).get("photo");
    register("analyzer", List.of("ANALYZE"), "PNG");
    ObjectNode body = Json.obj(); body.putArray("photoIds").add(protectedPhoto.get("id").asText());
    http.send("POST", "/api/v1/projects/" + protectedPhoto.get("projectId").asText() + "/culling-runs", body, null, 201);
    JsonNode analyzed = claim("analyzer"); assertEquals("ANALYZE", analyzed.at("/job/type").asText());
    finishCancelled(analyzed); String id = analyzed.at("/job/id").asText();
    String next = retry(id).get("id").asText(); assertEquals(next, claim("analyzer").at("/job/id").asText());
  }

  @Test
  void serverRestartRecoversProtectedRunningJobWithoutGrantingLegacyClaim() throws Exception {
    JsonNode initial = http.readyPhoto(); protectedWorker(); JsonNode photo = http.save(initial, edits(initial)).get("photo");
    String job = createJob(photo, "PREVIEW"); JsonNode first = claim("r9"), frozen = first.at("/job/request");
    http.close(); http.open();
    assertEquals("RETRY_WAIT", http.get("jobs/" + job).get("state").asText());
    http.db.execute("UPDATE job SET not_before=NULL WHERE id=?", job);
    register("legacy", List.of("PREVIEW", "EXPORT"), "PNG"); assertTrue(claim("legacy").isNull());
    protectedWorker(); JsonNode next = claim("r9"); assertEquals(job, next.at("/job/id").asText());
    assertNotEquals(first.get("attemptId"), next.get("attemptId")); assertEquals(frozen, next.at("/job/request"));
  }
}

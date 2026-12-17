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

/** Real HTTP/Jackson/SQLite, with explicit fixture ingest; no worker pixel-quality claim. */
class R10SkinRangeIntegrationTest {
  @TempDir Path temp;
  R9FaceProtectionIntegrationTest h;
  R5ReshapeIntegrationTest http;
  @BeforeEach void open() throws Exception {
    h = new R9FaceProtectionIntegrationTest(); h.temp = temp; h.open(); http = h.http;
    assertTrue(temp.toAbsolutePath().startsWith(Path.of(System.getProperty("java.io.tmpdir")).toAbsolutePath()));
  }
  @AfterEach void close() { if (h != null) h.close(); }
  Jobs jobs() { return h.jobs(); }
  Catalog catalog() { return http.context.getBean(Catalog.class); }
  ObjectNode edits(JsonNode photo, boolean protectedMask) {
    ObjectNode r = (ObjectNode) photo.at("/currentRevision/recipe").deepCopy(), layer = R10RecipeTest.layer();
    if (protectedMask) layer.set("mask", R9RecipeTest.mask());
    r.putArray("localAdjustments").add(layer); return r;
  }
  void capable() throws Exception { h.register("r10", List.of("PREVIEW", "EXPORT", "SKIN_RANGE", "FACE_PROTECTION"), "PNG", "JPEG", "RAW"); }
  JsonNode capability(String id) throws Exception {
    for (JsonNode tool : http.get("system/capabilities").get("tools")) if (tool.path("toolId").asText().equals(id)) return tool;
    return fail("Missing tool " + id);
  }
  void unavailable(String route, JsonNode body, String version) throws Exception {
    var response = http.raw("POST", "/api/v1/" + route, Json.str(body).getBytes(StandardCharsets.UTF_8), "application/json", version);
    assertEquals(503, response.status(), response.json().toString());
    assertEquals("SKIN_RANGE_UNAVAILABLE", response.json().at("/error/code").asText());
    assertTrue(response.json().at("/error/retryable").asBoolean());
    assertTrue(response.json().at("/error/message").asText().contains("SKIN_RANGE"));
  }
  void stale(String id) {
    WorkerRegistry.Worker w = jobs().workers.get(id);
    jobs().workers.put(id, new WorkerRegistry.Worker(w.capabilities(), w.runtime(), w.decoders(), Instant.now().minusSeconds(40)));
  }

  @Test void toolsRequireOneLiveWorkerWithBothTasksRangeAndAnActualDecoder() throws Exception {
    assertEquals("NOT_CONFIGURED", capability("SKIN_RANGE").path("availability").asText());
    h.register("old", List.of("PREVIEW", "EXPORT", "FACE_PROTECTION"), "PNG");
    h.register("preview", List.of("PREVIEW", "SKIN_RANGE"), "PNG");
    h.register("export", List.of("EXPORT", "SKIN_RANGE"), "PNG");
    h.register("no-decoder", List.of("PREVIEW", "EXPORT", "SKIN_RANGE"));
    assertEquals("NOT_CONFIGURED", capability("SKIN_RANGE").path("availability").asText());
    h.register("skin-only", List.of("PREVIEW", "EXPORT", "SKIN_RANGE"), "PNG");
    JsonNode tool = capability("SKIN_RANGE"); assertEquals("READY", tool.path("availability").asText());
    assertEquals("IMPLEMENTED", tool.path("implementationState").asText());
    assertEquals(Json.read("[2]"), tool.get("supportedRecipeVersions"));
    assertEquals(Json.read("[\"CPU\"]"), tool.get("executorKinds"));
    assertTrue(tool.path("reason").asText().contains("不是皮肤分割"));
    assertEquals("UNAVAILABLE", capability("FACE_DETECT").path("availability").asText());
    stale("skin-only"); assertEquals("NOT_CONFIGURED", capability("SKIN_RANGE").path("availability").asText());
  }

  @Test void presenceGatesEveryPreviewAndExportEvenForDisabledOrZeroSettingsAndRemovalRestoresLegacy() throws Exception {
    JsonNode photo = http.readyPhoto();
    for (int mode = 0; mode < 3; mode++) {
      ObjectNode r = edits(photo, false);
      if (mode == 1) R10RecipeTest.config(r).put("enabled", false);
      if (mode == 2) { ((ObjectNode) r.at("/localAdjustments/0")).put("enabled", false); ((ObjectNode) r.at("/localAdjustments/0/params")).put("amount", 0); }
      photo = http.save(photo, r).get("photo"); String id = photo.path("id").asText();
      Map<String, Object> before = http.snapshot(id);
      for (String quality : List.of("FAST", "EXACT")) {
        unavailable("photos/" + id + "/previews", Json.obj().put("revisionId", photo.path("currentRevisionId").asText()).put("previewQuality", quality), null);
        unavailable("photos/" + id + "/draft-previews", http.body(photo, r, true).put("previewQuality", quality), photo.path("version").asText());
      }
      for (String format : List.of("PNG", "JPEG")) unavailable("export-batches", h.exportBody(photo, format), null);
      assertEquals(before, http.snapshot(id)); assertTrue(h.claim(R5ReshapeIntegrationTest.WORKER).isNull());
    }
    ObjectNode old = edits(photo, false); ((ObjectNode) old.at("/localAdjustments/0/params")).remove("skinRange");
    JsonNode legacy = http.save(photo, old).get("photo");
    for (String type : List.of("PREVIEW", "EXPORT")) {
      String id = h.createJob(legacy, type); h.cancel(id); String next = h.retry(id).path("id").asText();
      JsonNode claimed = h.claim(R5ReshapeIntegrationTest.WORKER); assertEquals(next, claimed.at("/job/id").asText()); h.finishCancelled(claimed);
    }
  }

  @Test void taskDecoderAndBothFeaturesMustBelongToOneWorkerAtCreationAndClaim() throws Exception {
    JsonNode initial = http.readyPhoto(); ObjectNode recipe = edits(initial, false);
    // The protection requirement can come from another layer, including a disabled one.
    ((ArrayNode) recipe.get("localAdjustments")).add(R9RecipeTest.layer("LOCAL_COLOR").put("enabled", false));
    JsonNode photo = http.save(initial, recipe).get("photo"); String photoId = photo.path("id").asText();
    for (String type : List.of("PREVIEW", "EXPORT")) for (String decoder : List.of("PNG", "JPEG", "RAW")) {
      // Metadata fixtures test decoder routing only; no claim of actual RAW/JPEG decoding.
      http.db.execute("UPDATE photo_asset SET metadata_json=? WHERE id=?", Json.str(Json.obj().put("format", decoder).put("isRaw", decoder.equals("RAW"))), photoId);
      jobs().workers.clear();
      h.register("skin", List.of(type, "SKIN_RANGE"), decoder);
      h.register("face", List.of(type, "FACE_PROTECTION"), decoder);
      h.register("wrong-format", List.of(type, "SKIN_RANGE", "FACE_PROTECTION"), decoder.equals("PNG") ? "JPEG" : "PNG");
      h.register("wrong-task", List.of(type.equals("PREVIEW") ? "EXPORT" : "PREVIEW", "SKIN_RANGE", "FACE_PROTECTION"), decoder);
      Map<String, Object> before = http.snapshot(photoId);
      ApiException missing = assertThrows(ApiException.class, () -> h.createJobDirect(photo, type));
      assertEquals("SKIN_RANGE_UNAVAILABLE", missing.code); assertEquals(503, missing.status);
      assertTrue(missing.getMessage().contains("FACE_PROTECTION")); assertEquals(before, http.snapshot(photoId));
      h.register("right", List.of(type, "SKIN_RANGE", "FACE_PROTECTION"), decoder); stale("right");
      assertEquals("SKIN_RANGE_UNAVAILABLE", assertThrows(ApiException.class, () -> h.createJobDirect(photo, type)).code);
      assertEquals(before, http.snapshot(photoId));
      h.register("right", List.of(type, "SKIN_RANGE", "FACE_PROTECTION"), decoder); String id = h.createJob(photo, type);
      h.register("right", List.of(type, "SKIN_RANGE"), decoder); assertTrue(h.claim("right").isNull());
      for (String worker : List.of("skin", "face", "wrong-format", "wrong-task")) assertTrue(h.claim(worker).isNull(), worker);
      h.register("right", List.of(type, "SKIN_RANGE", "FACE_PROTECTION"), decoder);
      JsonNode claimed = h.claim("right"); assertEquals(id, claimed.at("/job/id").asText()); h.finishCancelled(claimed);
    }
  }

  @Test void rangeWithoutProtectedMaskNeedsNoFaceCapabilityAndDoesNotMoveTheSample() throws Exception {
    JsonNode initial = http.readyPhoto(); ObjectNode r = edits(initial, false);
    ((ObjectNode) r.at("/localAdjustments/0/mask")).put("x1", .6).put("x2", .9).put("inverted", true);
    R10RecipeTest.config(r).put("enabled", false).put("sampleX", .1).put("sampleY", .95);
    JsonNode photo = http.save(initial, r).get("photo"); jobs().workers.clear();
    h.register("skin-only", List.of("PREVIEW", "EXPORT", "SKIN_RANGE"), "PNG");
    assertEquals("NOT_CONFIGURED", capability("FACE_PROTECTION").path("availability").asText());
    for (String type : List.of("PREVIEW", "EXPORT")) {
      String job = h.createJob(photo, type); JsonNode claimed = h.claim("skin-only");
      assertEquals(job, claimed.at("/job/id").asText());
      assertEquals(R10RecipeTest.config(r), claimed.at("/job/request/recipe" + R10RecipeTest.RANGE));
      h.finishCancelled(claimed);
    }
  }

  @Test void invalidHttpJsonAndSchemaHaveNoPartialHistoryDraftOrDataWrites() throws Exception {
    JsonNode photo = http.readyPhoto(); String id = photo.path("id").asText(); Map<String, Object> before = http.snapshot(id);
    for (boolean draft : List.of(false, true)) {
      String valid = Json.str(http.body(photo, edits(photo, false), draft));
      List<String> invalid = new ArrayList<>(List.of(valid.replace("\"sampleX\":0.3", "\"sampleX\":true"),
          valid.replace("\"sampleX\":0.3", "\"sampleX\":1e999"), valid.replace("\"sampleX\":0.3", "\"sampleX\":NaN"),
          valid.replace("\"sampleX\":0.3", "\"sampleX\":0.3,\"sampleX\":0.4"), valid + " {}"));
      ObjectNode off = edits(photo, false); R10RecipeTest.config(off).put("enabled", false).remove("softness");
      invalid.add(Json.str(http.body(photo, off, draft)));
      ObjectNode nullRange = edits(photo, false); ((ObjectNode) nullRange.at("/localAdjustments/0/params")).putNull("skinRange");
      invalid.add(Json.str(http.body(photo, nullRange, draft)));
      for (String body : invalid) {
        assertNotEquals(valid, body);
        var response = http.raw("POST", "/api/v1/photos/" + id + (draft ? "/draft-previews" : "/revisions"), body.getBytes(StandardCharsets.UTF_8), "application/json", photo.path("version").asText());
        assertEquals(400, response.status(), response.json().toString()); assertEquals(before, http.snapshot(id));
      }
    }
  }

  @Test void persistedHistoryAndAllRenderSnapshotsKeepConfigAndEachFieldChangesRenderKey() throws Exception {
    JsonNode initial = http.readyPhoto(); capable(); ObjectNode r = edits(initial, true);
    JsonNode saved = http.save(initial, r), photo = saved.get("photo"), frozen = saved.at("/revision/recipe");
    String id = photo.path("id").asText(), revision = photo.path("currentRevisionId").asText();
    assertEquals(Json.hash(Json.canonical(frozen)), saved.at("/revision/recipeHash").asText());
    JsonNode exact = h.draft(photo, r, "EXACT"), formal = h.formal(photo), fast = h.draft(photo, r, "FAST");
    assertEquals(exact.get("renderKey"), formal.get("renderKey")); assertNotEquals(exact.get("renderKey"), fast.get("renderKey"));
    Map<String, JsonNode> requests = new LinkedHashMap<>();
    for (JsonNode preview : List.of(exact, formal, fast)) requests.put(preview.path("jobId").asText(), frozen);
    for (String format : List.of("PNG", "JPEG")) requests.put(http.send("POST", "/api/v1/export-batches", h.exportBody(photo, format), null, 202).at("/items/0/jobId").asText(), frozen);
    Set<String> keys = new HashSet<>(); keys.add(exact.path("renderKey").asText());
    for (String field : List.of("enabled", "sampleX", "sampleY", "tolerance", "softness")) {
      ObjectNode changed = r.deepCopy();
      if (field.equals("enabled")) R10RecipeTest.config(changed).put(field, false);
      else R10RecipeTest.config(changed).put(field, field.equals("tolerance") ? .1 : .7);
      JsonNode draft = h.draft(photo, changed, "EXACT"); assertTrue(keys.add(draft.path("renderKey").asText()), field);
      h.cancel(draft.path("jobId").asText());
    }
    R10RecipeTest.config(r).put("enabled", false).put("sampleX", .9);
    JsonNode later = http.save(photo, r).get("photo"); http.close(); http.open();
    assertEquals(later.path("currentRevisionId"), http.get("photos/" + id).get("currentRevisionId"));
    assertEquals(frozen, http.move(http.get("photos/" + id), revision).at("/currentRevision/recipe"));
    assertFalse(http.move(http.get("photos/" + id), later.path("currentRevisionId").asText()).at("/currentRevision/recipe" + R10RecipeTest.RANGE + "/enabled").asBoolean());
    assertEquals(3, http.get("photos/" + id + "/revisions").get("items").size());
    h.register("old", List.of("PREVIEW", "EXPORT", "FACE_PROTECTION"), "PNG"); assertTrue(h.claim("old").isNull()); capable();
    for (int i = 0; i < requests.size(); i++) {
      JsonNode claimed = h.claim("r10"); String job = claimed.at("/job/id").asText();
      assertTrue(requests.containsKey(job)); assertEquals(requests.get(job), claimed.at("/job/request/recipe")); h.finishCancelled(claimed);
    }
    for (String job : requests.keySet()) assertEquals(frozen, http.get("jobs/" + job).at("/request/recipe"));
    http.db.validate();
  }

  @Test void failedAndCancelledRetriesKeepFrozenRecipeAndBatchPointerWhenCurrentRecipeChanges() throws Exception {
    JsonNode photo = http.readyPhoto(); capable(); photo = http.save(photo, edits(photo, true)).get("photo");
    for (String type : List.of("PREVIEW", "EXPORT")) {
      String job = h.createJob(photo, type); JsonNode request = http.get("jobs/" + job).get("request"); h.cancel(job);
      ObjectNode old = edits(photo, false); ((ObjectNode) old.at("/localAdjustments/0/params")).remove("skinRange");
      JsonNode current = http.save(photo, old).get("photo"); jobs().workers.remove("r10");
      Map<String, Object> before = http.snapshot(photo.path("id").asText());
      unavailable("jobs/" + job + "/retry", Json.obj(), null); assertEquals(before, http.snapshot(photo.path("id").asText()));
      capable(); JsonNode retried = h.retry(job); String next = retried.path("id").asText();
      assertEquals(request.get("recipe"), retried.at("/request/recipe")); assertEquals(job, retried.at("/request/retryOf").asText());
      if (type.equals("EXPORT")) assertEquals(next, http.db.one("SELECT job_id FROM export_item WHERE batch_id=?", request.path("batchId").asText()).get("job_id"));
      assertTrue(h.claim(R5ReshapeIntegrationTest.WORKER).isNull()); JsonNode active = h.claim("r10"); assertEquals(next, active.at("/job/id").asText());
      http.worker("jobs/" + next + "/fail", h.credentials(active).put("errorCode", "R10_TEST_FAILURE").put("retryable", false));
      jobs().workers.remove("r10"); before = http.snapshot(photo.path("id").asText());
      unavailable("jobs/" + next + "/retry", Json.obj(), null); assertEquals(before, http.snapshot(photo.path("id").asText()));
      capable(); String retriedAgain = h.retry(next).path("id").asText(); JsonNode claimed = h.claim("r10");
      assertEquals(retriedAgain, claimed.at("/job/id").asText()); assertEquals(request.get("recipe"), claimed.at("/job/request/recipe")); h.finishCancelled(claimed);
      photo = http.save(current, edits(current, true)).get("photo");
    }
  }

  @Test void automaticRetryAndLeaseRecoveryKeepBothFeatureRequirements() throws Exception {
    JsonNode initial = http.readyPhoto(); capable(); JsonNode photo = http.save(initial, edits(initial, true)).get("photo");
    h.register("face-only", List.of("PREVIEW", "EXPORT", "FACE_PROTECTION"), "PNG");
    for (String type : List.of("PREVIEW", "EXPORT")) {
      String job = h.createJob(photo, type); JsonNode first = h.claim("r10"), request = first.at("/job/request");
      http.worker("jobs/" + job + "/fail", h.credentials(first).put("errorCode", "R10_TRANSIENT").put("retryable", true));
      assertEquals("RETRY_WAIT", http.get("jobs/" + job).path("state").asText()); http.db.execute("UPDATE job SET not_before=NULL WHERE id=?", job);
      assertTrue(h.claim("face-only").isNull()); JsonNode second = h.claim("r10"); assertEquals(request, second.at("/job/request"));
      http.db.execute("UPDATE job SET lease_until=? WHERE id=?", Instant.now().minusSeconds(60).toString(), job); jobs().recoverExpired();
      http.db.execute("UPDATE job SET not_before=NULL WHERE id=?", job); assertTrue(h.claim("face-only").isNull());
      JsonNode third = h.claim("r10"); assertEquals(request, third.at("/job/request")); assertNotEquals(first.get("attemptId"), third.get("attemptId")); h.finishCancelled(third);
      assertEquals(3, http.db.query("SELECT * FROM job_attempt WHERE job_id=?", job).size());
    }
  }

  @Test void runningRestartRecoveryStillRejectsWorkersThatLostEitherFeature() throws Exception {
    JsonNode initial = http.readyPhoto(); capable(); JsonNode photo = http.save(initial, edits(initial, true)).get("photo");
    String job = h.createJob(photo, "EXPORT"); JsonNode first = h.claim("r10"), frozen = first.at("/job/request");
    http.close(); http.open(); assertEquals("RETRY_WAIT", http.get("jobs/" + job).path("state").asText());
    http.db.execute("UPDATE job SET not_before=NULL WHERE id=?", job);
    h.register("skin", List.of("EXPORT", "SKIN_RANGE"), "PNG"); h.register("face", List.of("EXPORT", "FACE_PROTECTION"), "PNG");
    assertTrue(h.claim("skin").isNull()); assertTrue(h.claim("face").isNull()); capable(); JsonNode next = h.claim("r10");
    assertEquals(job, next.at("/job/id").asText()); assertNotEquals(first.get("attemptId"), next.get("attemptId")); assertEquals(frozen, next.at("/job/request"));
  }

  @Test void mixedBatchRollsBackAndReplayAndQueueSkippingKeepOriginalSnapshots() throws Exception {
    JsonNode initial = http.readyPhoto(), photo = http.save(initial, edits(initial, true)).get("photo");
    String id = photo.path("id").asText(), copy = Json.id();
    http.db.execute("INSERT INTO photo_asset(id,project_id,original_blob_id,display_name,import_state,metadata_json,current_revision_id,version,created_at) SELECT ?,project_id,original_blob_id,'legacy.png',import_state,metadata_json,NULL,1,created_at FROM photo_asset WHERE id=?", copy, id);
    http.db.execute("INSERT INTO photo_organization(photo_id) VALUES(?)", copy);
    String oldRevision = catalog().insertRevision(copy, null, new Recipe().defaults(copy, catalog().row(copy).get("sha256").toString(), 1), "legacy");
    http.db.execute("UPDATE photo_asset SET current_revision_id=? WHERE id=?", oldRevision, copy);
    ObjectNode body = h.exportBody(photo, "PNG"); ArrayNode items = body.putArray("items");
    items.add(Json.obj().put("photoId", copy).put("revisionId", oldRevision));
    items.add(Json.obj().put("photoId", id).put("revisionId", photo.path("currentRevisionId").asText()));
    Map<String, Object> before = http.snapshot(id); unavailable("export-batches", body, null); assertEquals(before, http.snapshot(id));
    capable(); JsonNode batch = Json.M.valueToTree(catalog().exportBatch(body, "r10-replay")); jobs().workers.remove("r10");
    before = http.snapshot(id); assertEquals(batch, Json.M.valueToTree(catalog().exportBatch(body, "r10-replay"))); assertEquals(before, http.snapshot(id));
    JsonNode old = h.claim(R5ReshapeIntegrationTest.WORKER); assertEquals(copy, old.at("/job/photoId").asText()); h.finishCancelled(old);
    assertTrue(h.claim(R5ReshapeIntegrationTest.WORKER).isNull()); capable(); JsonNode next = h.claim("r10"); assertEquals(id, next.at("/job/photoId").asText());
    assertEquals(photo.at("/currentRevision/recipe"), next.at("/job/request/recipe"));
  }

  @Test void analysisAndItsRetryRemainIndependentOfBothRenderExtensions() throws Exception {
    JsonNode initial = http.readyPhoto(), photo = http.save(initial, edits(initial, true)).get("photo");
    h.register("analyzer", List.of("ANALYZE"), "PNG"); ObjectNode body = Json.obj(); body.putArray("photoIds").add(photo.path("id").asText());
    http.send("POST", "/api/v1/projects/" + photo.path("projectId").asText() + "/culling-runs", body, null, 201);
    JsonNode claimed = h.claim("analyzer"); assertEquals("ANALYZE", claimed.at("/job/type").asText()); h.finishCancelled(claimed);
    String next = h.retry(claimed.at("/job/id").asText()).path("id").asText(); assertEquals(next, h.claim("analyzer").at("/job/id").asText());
  }
}

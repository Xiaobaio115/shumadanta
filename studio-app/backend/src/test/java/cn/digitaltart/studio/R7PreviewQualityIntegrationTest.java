package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;

/** Real HTTP/Jackson and isolated SQLite; artifact bytes are fixtures, not R7 pixel evidence. */
class R7PreviewQualityIntegrationTest {
  @TempDir Path temp;
  R5ReshapeIntegrationTest http;

  @BeforeEach void open() throws Exception {
    http = new R5ReshapeIntegrationTest();
    http.temp = temp;
    http.open();
  }

  @AfterEach void close() { if (http != null) http.close(); }

  String route(JsonNode photo, boolean draft) {
    return "/api/v1/photos/" + photo.get("id").asText() + (draft ? "/draft-previews" : "/previews");
  }

  ObjectNode body(JsonNode photo, boolean draft) {
    ObjectNode body = Json.obj().put(draft ? "basisRevisionId" : "revisionId", photo.get("currentRevisionId").asText());
    if (draft) body.set("recipe", photo.at("/currentRevision/recipe").deepCopy());
    return body;
  }

  JsonNode preview(JsonNode photo, boolean draft, ObjectNode body) throws Exception {
    return http.send("POST", route(photo, draft), body, photo.get("version").asText(), 202);
  }

  JsonNode request(JsonNode ticket) throws Exception {
    return http.get("jobs/" + ticket.get("jobId").asText()).get("request");
  }

  JsonNode claim() throws Exception {
    return http.worker("jobs/claim", Json.obj().put("workerId", R5ReshapeIntegrationTest.WORKER));
  }

  JsonNode fail(JsonNode claimed, boolean retryable) throws Exception {
    return http.worker("jobs/" + claimed.at("/job/id").asText() + "/fail",
        Json.obj().put("attemptId", claimed.get("attemptId").asText())
            .put("leaseToken", claimed.get("leaseToken").asText())
            .put("errorCode", "R7_FIXTURE_FAILURE").put("retryable", retryable));
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void defaultAndExplicitExactKeepLegacyKeyWhileFastAndSizesAreIsolated(boolean draft) throws Exception {
    JsonNode photo = http.readyPhoto();
    JsonNode defaultTicket = preview(photo, draft, body(photo, draft));
    JsonNode exactTicket = preview(photo, draft, body(photo, draft).put("previewQuality", "EXACT").put("maxEdge", 1600));
    JsonNode fastTicket = preview(photo, draft, body(photo, draft).put("previewQuality", "FAST"));
    JsonNode frozen = request(defaultTicket);
    String legacyKey = Json.hash(Json.canonical(frozen.get("recipe")) + "|1600|8bit-srgb-cpu-m1");
    assertEquals(legacyKey, defaultTicket.get("renderKey").asText());
    assertEquals(defaultTicket.get("renderKey"), exactTicket.get("renderKey"));
    assertNotEquals(defaultTicket.get("renderKey"), fastTicket.get("renderKey"));
    // R43 must not reuse a FAST artifact produced before transparent-crop correction.
    String oldFastKey = Json.hash(Json.canonical(frozen.get("recipe")) + "|1600|8bit-srgb-cpu-m1|previewQuality=FAST");
    assertNotEquals(oldFastKey, fastTicket.get("renderKey").asText());
    for (JsonNode ticket : List.of(defaultTicket, exactTicket, fastTicket)) {
      String quality = ticket == fastTicket ? "FAST" : "EXACT";
      assertEquals(quality, ticket.get("previewQuality").asText());
      assertEquals(quality, request(ticket).get("previewQuality").asText());
      assertEquals(ticket.get("renderKey"), request(ticket).get("renderKey"));
      assertEquals(frozen.get("recipe"), request(ticket).get("recipe"));
      assertFalse(request(ticket).get("recipe").has("previewQuality"));
      if (draft) assertEquals(defaultTicket.get("draftHash"), ticket.get("draftHash"));
    }
    JsonNode smallExact = preview(photo, draft, body(photo, draft).put("maxEdge", 800));
    JsonNode smallFast = preview(photo, draft, body(photo, draft).put("maxEdge", 800).put("previewQuality", "FAST"));
    assertEquals(4, Set.of(legacyKey, fastTicket.get("renderKey").asText(),
        smallExact.get("renderKey").asText(), smallFast.get("renderKey").asText()).size());
    if (draft) {
      ObjectNode changed = body(photo, true).put("previewQuality", "FAST").put("draftHash", "same-client-hash");
      JsonNode first = preview(photo, true, changed);
      ((ObjectNode) changed.at("/recipe/framing")).put("rotateQuarterTurns", 1);
      JsonNode next = preview(photo, true, changed);
      assertNotEquals(first.get("renderKey"), next.get("renderKey"));
      assertEquals(first.get("draftHash"), next.get("draftHash"));
    }
    assertEquals(photo.get("currentRevisionId"), http.get("photos/" + photo.get("id").asText()).get("currentRevisionId"));
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void malformedQualityAndOtherFailuresNeverCreateJobsOrChangeHistory(boolean draft) throws Exception {
    JsonNode photo = http.readyPhoto(); String id = photo.get("id").asText();
    Map<String, Object> before = http.snapshot(id);
    for (JsonNode invalid : List.of(NullNode.instance, BooleanNode.TRUE, BooleanNode.FALSE,
        IntNode.valueOf(1), DoubleNode.valueOf(1.0), Json.obj(), Json.M.createArrayNode(),
        TextNode.valueOf(""), TextNode.valueOf("fast"), TextNode.valueOf("exact"),
        TextNode.valueOf(" FAST"), TextNode.valueOf("EXACT "), TextNode.valueOf("DRAFT"))) {
      ObjectNode bad = body(photo, draft); bad.set("previewQuality", invalid);
      http.send("POST", route(photo, draft), bad, photo.get("version").asText(), 400);
      assertEquals(before, http.snapshot(id), invalid.toString());
    }
    for (JsonNode edge : List.of(NullNode.instance, IntNode.valueOf(63), IntNode.valueOf(1601), TextNode.valueOf("800"))) {
      ObjectNode bad = body(photo, draft).put("previewQuality", "FAST"); bad.set("maxEdge", edge);
      http.send("POST", route(photo, draft), bad, photo.get("version").asText(), 400);
      assertEquals(before, http.snapshot(id));
    }
    String valid = Json.str(body(photo, draft).put("previewQuality", "FAST"));
    for (String bad : List.of(valid.replace("\"previewQuality\":\"FAST\"", "\"previewQuality\":\"FAST\",\"previewQuality\":\"EXACT\""), valid + " {}")) {
      var response = http.raw("POST", route(photo, draft), bad.getBytes(StandardCharsets.UTF_8), "application/json", photo.get("version").asText());
      assertEquals(400, response.status()); assertEquals(before, http.snapshot(id));
    }
    if (draft) {
      http.send("POST", route(photo, true), body(photo, true).put("previewQuality", "FAST"), null, 428);
      assertEquals(before, http.snapshot(id));
      http.send("POST", route(photo, true), body(photo, true).put("previewQuality", "FAST"), "999", 409);
      assertEquals(before, http.snapshot(id));
    }
    http.db.validate();
  }

  @ParameterizedTest
  @CsvSource({"EXACT,true", "FAST,true", "EXACT,false", "FAST,false"})
  void restartAndManualRetryPreserveFrozenQualityKeyAndRecipe(String quality, boolean draft) throws Exception {
    JsonNode photo = http.readyPhoto();
    JsonNode ticket = preview(photo, draft, body(photo, draft).put("previewQuality", quality));
    String id = ticket.get("jobId").asText(); JsonNode frozen = request(ticket);
    http.close(); http.open();
    assertEquals(frozen, http.get("jobs/" + id).get("request"));
    http.register("PREVIEW");
    JsonNode claimed = claim(); assertEquals(id, claimed.at("/job/id").asText());
    assertEquals(frozen, claimed.at("/job/request"));
    assertEquals("FAILED", fail(claimed, false).get("state").asText());
    JsonNode retried = http.send("POST", "/api/v1/jobs/" + id + "/retry", Json.obj(), null, 202);
    ObjectNode expected = frozen.deepCopy(); expected.put("retryOf", id);
    assertNotEquals(id, retried.get("id").asText());
    assertEquals(expected, retried.get("request"));
    assertEquals(expected, claim().at("/job/request"));
    assertEquals(frozen, http.get("jobs/" + id).get("request"));
    http.db.validate();
  }

  @ParameterizedTest
  @ValueSource(strings = {"EXACT", "FAST"})
  void automaticRetryPreservesQualityAndKey(String quality) throws Exception {
    JsonNode photo = http.readyPhoto();
    JsonNode ticket = preview(photo, true, body(photo, true).put("previewQuality", quality));
    String id = ticket.get("jobId").asText(); JsonNode frozen = request(ticket);
    JsonNode first = claim();
    assertEquals("RETRY_WAIT", fail(first, true).get("state").asText());
    http.db.execute("UPDATE job SET not_before=? WHERE id=?", "2000-01-01T00:00:00Z", id);
    JsonNode second = claim();
    assertEquals(id, second.at("/job/id").asText());
    assertNotEquals(first.get("attemptId"), second.get("attemptId"));
    assertEquals(frozen, second.at("/job/request"));
  }

  void assertPhotoPreview(String photoId, String artifactId, String quality) throws Exception {
    JsonNode photo = http.get("photos/" + photoId);
    assertEquals(artifactId, photo.get("previewArtifactId").isNull() ? null : photo.get("previewArtifactId").asText());
    assertEquals(quality, photo.get("previewQuality").isNull() ? null : photo.get("previewQuality").asText());
    JsonNode item = http.get("projects/" + photo.get("projectId").asText() + "/photos").at("/items/0");
    assertEquals(photo.get("previewArtifactId"), item.get("previewArtifactId"));
    assertEquals(photo.get("previewQuality"), item.get("previewQuality"));
  }

  String completePreview(JsonNode ticket) throws Exception {
    JsonNode claimed = claim(); assertEquals(ticket.get("jobId"), claimed.at("/job/id"));
    return http.complete(claimed).at("/artifacts/0/id").asText();
  }

  @Test
  void photoRestorationLabelsActualArtifactIncludingLegacyProxyAndLatestFast() throws Exception {
    JsonNode photo = http.readyPhoto(); String id = photo.get("id").asText();
    assertPhotoPreview(id, photo.get("previewArtifactId").asText(), "EXACT");
    JsonNode legacy = preview(photo, false, body(photo, false));
    ObjectNode legacyRequest = (ObjectNode) request(legacy); legacyRequest.remove("previewQuality");
    http.db.execute("UPDATE job SET request_json=? WHERE id=?", Json.str(legacyRequest), legacy.get("jobId").asText());
    String legacyArtifact = completePreview(legacy);
    assertPhotoPreview(id, legacyArtifact, "EXACT");
    String fastArtifact = completePreview(preview(photo, false, body(photo, false).put("previewQuality", "FAST")));
    assertPhotoPreview(id, fastArtifact, "FAST");
    String exactDraft = completePreview(preview(photo, true, body(photo, true).put("previewQuality", "EXACT")));
    assertPhotoPreview(id, fastArtifact, "FAST");
    JsonNode pendingExact = preview(photo, false, body(photo, false));
    assertPhotoPreview(id, fastArtifact, "FAST");
    String exactArtifact = completePreview(pendingExact);
    assertPhotoPreview(id, exactArtifact, "EXACT");
    completePreview(preview(photo, true, body(photo, true).put("previewQuality", "FAST")));
    assertPhotoPreview(id, exactArtifact, "EXACT");
    http.close(); http.open();
    assertPhotoPreview(id, exactArtifact, "EXACT");
    JsonNode saved = http.save(http.get("photos/" + id), photo.at("/currentRevision/recipe"));
    assertPhotoPreview(id, exactDraft, "EXACT");
    http.close(); http.open();
    assertPhotoPreview(id, exactDraft, "EXACT");
    assertFalse(saved.at("/revision/recipe").has("previewQuality"));
    http.db.validate();
  }

  @ParameterizedTest
  @CsvSource({"FAST,1600,false", "EXACT,800,false", "EXACT,1600,true"})
  void savedHeadRejectsDifferentDraftQualitySizeOrRecipe(String quality, int edge, boolean changed) throws Exception {
    JsonNode photo = http.readyPhoto();
    ObjectNode draft = body(photo, true).put("previewQuality", quality).put("maxEdge", edge).put("draftHash", "client-tag");
    completePreview(preview(photo, true, draft));
    ObjectNode recipe = (ObjectNode) draft.get("recipe").deepCopy();
    if (changed) ((ObjectNode) recipe.get("framing")).put("rotateQuarterTurns", 1);
    http.save(photo, recipe);
    assertPhotoPreview(photo.get("id").asText(), null, null);
  }

  ObjectNode exportBody(JsonNode photo) {
    ObjectNode body = Json.obj().put("projectId", photo.get("projectId").asText());
    body.putArray("items").add(Json.obj().put("photoId", photo.get("id").asText()).put("revisionId", photo.get("currentRevisionId").asText()));
    body.putObject("options").put("format", "PNG");
    return body;
  }

  @Test
  void exportsRejectQualityAtEveryRequestLevelAndIdempotentReplay() throws Exception {
    JsonNode photo = http.readyPhoto(); String id = photo.get("id").asText();
    Map<String, Object> before = http.snapshot(id);
    for (String pointer : List.of("", "/options", "/items/0")) {
      for (JsonNode quality : List.of(TextNode.valueOf("EXACT"), TextNode.valueOf("FAST"), NullNode.instance)) {
        ObjectNode bad = exportBody(photo); ((ObjectNode) bad.at(pointer)).set("previewQuality", quality);
        http.send("POST", "/api/v1/export-batches", bad, null, 400);
        assertEquals(before, http.snapshot(id));
      }
    }
    Catalog catalog = http.context.getBean(Catalog.class);
    JsonNode batch = Json.M.valueToTree(catalog.exportBatch(exportBody(photo), "r7-replay"));
    Map<String, Object> after = http.snapshot(id);
    assertEquals(batch, Json.M.valueToTree(catalog.exportBatch(exportBody(photo), "r7-replay")));
    for (String pointer : List.of("", "/options", "/items/0")) {
      ObjectNode bad = exportBody(photo); ((ObjectNode) bad.at(pointer)).put("previewQuality", "FAST");
      assertThrows(ApiException.class, () -> catalog.exportBatch(bad, "r7-replay"));
      assertEquals(after, http.snapshot(id));
    }
    JsonNode claimed = claim(); assertEquals("EXPORT", claimed.at("/job/type").asText());
    JsonNode request = claimed.at("/job/request");
    assertFalse(request.has("previewQuality")); assertFalse(request.get("options").has("previewQuality"));
    assertEquals(photo.at("/currentRevision/recipe"), request.get("recipe"));
    assertEquals(95, request.at("/options/quality").asInt());
    http.db.validate();
  }
}

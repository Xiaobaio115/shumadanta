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

/** Real Spring HTTP/Jackson/filter and isolated SQLite. Ingest uses a fixture, never evidence of R6 pixels. */
class R6CreativeIntegrationTest {
  @TempDir Path temp;
  R5ReshapeIntegrationTest http;
  @BeforeEach void open() throws Exception {
    http = new R5ReshapeIntegrationTest(); http.temp = temp; http.open();
  }
  @AfterEach void close() { if (http != null) http.close(); }

  ObjectNode edits(JsonNode photo) {
    ObjectNode r = http.edits(photo), creative = R6RecipeTest.recipe();
    for (JsonNode layer : creative.get("localAdjustments")) ((ArrayNode) r.get("localAdjustments")).add(layer.deepCopy());
    r.set("detail", creative.get("detail")); r.set("overlays", creative.get("overlays"));
    ((ObjectNode) r.get("framing")).put("rotateQuarterTurns", 1).put("flipX", true);
    return r;
  }
  JsonNode draft(JsonNode photo, ObjectNode recipe) throws Exception {
    return http.send("POST", "/api/v1/photos/" + photo.get("id").asText() + "/draft-previews",
        http.body(photo, recipe, true), photo.get("version").asText(), 202);
  }

  @Test
  void invalidCreativeRequestsAreAtomicForSaveAndDraftIncludingRawJson() throws Exception {
    JsonNode photo = http.readyPhoto(); String id = photo.get("id").asText();
    List<ObjectNode> invalid = new ArrayList<>();
    for (int i = 1; i <= 3; i++) {
      ObjectNode r = edits(photo); ((ObjectNode) r.at("/localAdjustments/" + i)).put("enabled", false);
      ((ObjectNode) r.at("/localAdjustments/" + i + "/params")).put("amount", true); invalid.add(r);
      r = edits(photo); ((ObjectNode) r.at("/localAdjustments/" + i + "/params")).put("extra", 1); invalid.add(r);
    }
    for (String field : List.of("size", "opacity", "font", "color", "text", "version", "enabled")) {
      ObjectNode r = edits(photo); R6RecipeTest.firstOverlay(r).put("enabled", false).put("opacity", 0).remove(field); invalid.add(r);
    }
    ObjectNode r = edits(photo); ((ObjectNode) r.at("/detail")).put("denoise", true); invalid.add(r);
    r = edits(photo); ((ObjectNode) r.at("/detail")).put("extra", 1); invalid.add(r);
    r = edits(photo); ((ObjectNode) r.at("/detail/superResolution")).put("enabled", true); invalid.add(r);
    r = edits(photo); R6RecipeTest.firstOverlay(r).put("font", "Arial"); invalid.add(r);
    r = edits(photo); R6RecipeTest.firstOverlay(r).put("text", "a\nb\nc\n"); invalid.add(r);
    r = edits(photo); ((ObjectNode) r.at("/overlays/1")).put("id", "text"); invalid.add(r);
    r = edits(photo); ArrayNode items = r.putArray("overlays");
    for (int i = 0; i < 17; i++) items.add(R6RecipeTest.overlay("STICKER", "item-" + i).put("enabled", false)); invalid.add(r);
    Map<String, Object> before = http.snapshot(id);
    for (ObjectNode bad : invalid) for (boolean draft : List.of(false, true)) {
      var response = http.raw("POST", "/api/v1/photos/" + id + (draft ? "/draft-previews" : "/revisions"),
          Json.str(http.body(photo, bad, draft)).getBytes(StandardCharsets.UTF_8), "application/json", photo.get("version").asText());
      assertEquals(400, response.status(), response.json().toString()); assertEquals(before, http.snapshot(id));
    }
    for (boolean draft : List.of(false, true)) {
      String valid = Json.str(http.body(photo, edits(photo), draft));
      for (String bad : List.of(valid.replace("\"denoise\":0.25", "\"denoise\":1e999"),
          valid.replace("\"size\":0.4", "\"size\":0.4,\"size\":0.5"), valid + " {}")) {
        assertNotEquals(valid, bad);
        var response = http.raw("POST", "/api/v1/photos/" + id + (draft ? "/draft-previews" : "/revisions"),
            bad.getBytes(StandardCharsets.UTF_8), "application/json", photo.get("version").asText());
        assertEquals(400, response.status()); assertEquals(before, http.snapshot(id));
      }
    }
    http.db.validate();
  }

  @Test
  void draftHistoryRestartUndoAndFrozenPngJpegBatchesRetainEveryCreativeField() throws Exception {
    JsonNode initial = http.readyPhoto(); String id = initial.get("id").asText();
    ObjectNode input = edits(initial); JsonNode saved = http.save(initial, input), photo = saved.get("photo");
    JsonNode frozen = saved.at("/revision/recipe"); String revision = saved.at("/revision/id").asText();
    assertEquals(4, frozen.get("localAdjustments").size()); assertEquals(.25, frozen.at("/detail/denoise").asDouble());
    assertEquals("#ABC123", frozen.at("/localAdjustments/1/params/color").asText());
    Map<String, JsonNode> requests = new LinkedHashMap<>();
    JsonNode draft = draft(photo, input), formal = http.send("POST", "/api/v1/photos/" + id + "/previews",
        Json.obj().put("revisionId", revision).put("maxEdge", 800), null, 202);
    assertEquals(draft.get("renderKey"), formal.get("renderKey"));
    for (JsonNode response : List.of(draft, formal)) {
      String job = response.get("jobId").asText(); requests.put(job, http.get("jobs/" + job).get("request"));
    }
    for (String format : List.of("PNG", "JPEG")) {
      ObjectNode body = Json.obj().put("projectId", photo.get("projectId").asText());
      body.putArray("items").add(Json.obj().put("photoId", id).put("revisionId", revision));
      body.putObject("options").put("format", format);
      JsonNode batch = http.send("POST", "/api/v1/export-batches", body, null, 202);
      String job = batch.at("/items/0/jobId").asText(); requests.put(job, http.get("jobs/" + job).get("request"));
    }
    for (JsonNode request : requests.values()) assertEquals(frozen, request.get("recipe"));
    input.putArray("overlays"); input.putObject("detail");
    ((ObjectNode) input.at("/localAdjustments/1")).put("enabled", false);
    JsonNode later = http.save(photo, input).get("photo"); String laterRevision = later.get("currentRevisionId").asText();
    http.close(); http.open();
    assertEquals(laterRevision, http.get("photos/" + id).get("currentRevisionId").asText());
    assertEquals(frozen, http.move(http.get("photos/" + id), revision).at("/currentRevision/recipe"));
    JsonNode restored = http.move(http.get("photos/" + id), laterRevision);
    assertTrue(restored.at("/currentRevision/recipe/overlays").isEmpty());
    assertEquals(0, restored.at("/currentRevision/recipe/detail/denoise").asDouble());
    for (var entry : requests.entrySet()) assertEquals(entry.getValue(), http.get("jobs/" + entry.getKey()).get("request"));
    assertEquals(3, http.get("photos/" + id + "/revisions").get("items").size());
    // Claims prove immutable transport only. No fixture completion is presented as creative rendering.
    http.register("PREVIEW", "EXPORT");
    JsonNode claimed = http.worker("jobs/claim", Json.obj().put("workerId", R5ReshapeIntegrationTest.WORKER));
    assertEquals(requests.get(claimed.at("/job/id").asText()), claimed.at("/job/request"));
    http.db.validate();
  }

  @Test
  void draftKeysTrackLayerOrderDetailAndOverlayChangesAndRejectStaleBasis() throws Exception {
    JsonNode photo = http.readyPhoto(); String id = photo.get("id").asText(); ObjectNode input = edits(photo);
    Set<String> keys = new HashSet<>(); keys.add(draft(photo, input).get("renderKey").asText());
    ArrayNode overlays = (ArrayNode) input.get("overlays"); JsonNode first = overlays.remove(0); overlays.add(first);
    keys.add(draft(photo, input).get("renderKey").asText());
    ((ObjectNode) input.at("/detail")).put("clarity", .75); keys.add(draft(photo, input).get("renderKey").asText());
    ((ObjectNode) input.at("/localAdjustments/3/params")).put("sourceOffsetX", .4); keys.add(draft(photo, input).get("renderKey").asText());
    R6RecipeTest.firstOverlay(input).put("enabled", false); keys.add(draft(photo, input).get("renderKey").asText());
    assertEquals(5, keys.size()); assertEquals(1, http.get("photos/" + id + "/revisions").get("items").size());
    http.save(photo, input); Map<String, Object> before = http.snapshot(id);
    for (boolean draft : List.of(false, true)) {
      var response = http.raw("POST", "/api/v1/photos/" + id + (draft ? "/draft-previews" : "/revisions"),
          Json.str(http.body(photo, input, draft)).getBytes(StandardCharsets.UTF_8), "application/json", photo.get("version").asText());
      assertEquals(409, response.status()); assertEquals(before, http.snapshot(id));
    }
  }

  @Test
  void creativeCapabilitiesKeepLegacyFieldsAndRequirePreviewExportWithExplicitFontRequirement() throws Exception {
    List<String> ids = List.of("LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL", "DETAIL_ENHANCE", "OVERLAYS");
    for (String id : ids) assertEquals("NOT_CONFIGURED", http.capability(id).get("availability").asText());
    for (String capability : List.of("PREVIEW", "EXPORT")) {
      http.register(capability);
      for (String id : ids) assertEquals("NOT_CONFIGURED", http.capability(id).get("availability").asText());
    }
    http.register("PREVIEW", "EXPORT");
    for (String id : ids) {
      JsonNode capability = http.capability(id);
      assertEquals("READY", capability.get("availability").asText());
      assertEquals("IMPLEMENTED", capability.get("implementationState").asText());
      assertEquals(2, capability.at("/supportedRecipeVersions/0").asInt());
      assertEquals("CPU", capability.at("/executorKinds/0").asText());
      assertEquals(20, capability.at("/inputLimits/maxBatch").asInt());
    }
    JsonNode overlays = http.capability("OVERLAYS");
    assertEquals(16, overlays.at("/inputLimits/maxOverlays").asInt());
    assertEquals("SYSTEM_SANS", overlays.at("/inputLimits/fonts/0").asText());
    assertTrue(overlays.get("reason").asText().contains("Microsoft YaHei"));
    assertTrue(overlays.get("reason").asText().contains("SYSTEM_FONT_UNAVAILABLE"));
    assertTrue(http.capability("DETAIL_ENHANCE").get("reason").asText().contains("基础降噪/清晰度"));
    for (String id : List.of("LOCAL_RETOUCH", "MANUAL_RESHAPE", "BASIC_COLOR", "FRAMING"))
      assertEquals("READY", http.capability(id).get("availability").asText());
    for (String id : List.of("AI_BEAUTIFY", "AI_BACKGROUND", "AI_ERASE", "LAYERS"))
      assertEquals("BLOCKED", http.capability(id).get("availability").asText());
    Jobs jobs = http.context.getBean(Jobs.class);
    jobs.workers.replaceAll((id, worker) -> new WorkerRegistry.Worker(worker.capabilities(), worker.runtime(), worker.decoders(), Instant.now().minusSeconds(60)));
    for (String id : ids) assertEquals("NOT_CONFIGURED", http.capability(id).get("availability").asText());
  }
}

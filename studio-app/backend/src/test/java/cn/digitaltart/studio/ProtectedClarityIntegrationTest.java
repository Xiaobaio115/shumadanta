package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** Real HTTP and SQLite routing tests; fixture worker outputs do not validate rendered pixels. */
class ProtectedClarityIntegrationTest {
  static final String METHOD = "CLARITY_PROTECTED_V1";
  @TempDir Path temp;
  R9FaceProtectionIntegrationTest h;
  R5ReshapeIntegrationTest http;
  @BeforeEach void open() throws Exception {
    h = new R9FaceProtectionIntegrationTest(); h.temp = temp; h.open(); http = h.http;
  }
  @AfterEach void close() { if (h != null) h.close(); }
  ObjectNode recipe(JsonNode photo, double amount, boolean versioned) {
    ObjectNode r = (ObjectNode) photo.at("/currentRevision/recipe").deepCopy();
    ObjectNode detail = (ObjectNode) r.get("detail"); detail.put("clarity", amount);
    if (versioned) detail.put("clarityMethod", METHOD); else detail.remove("clarityMethod");
    return r;
  }
  JsonNode capability() throws Exception {
    for (JsonNode tool : http.get("system/capabilities").path("tools"))
      if (METHOD.equals(tool.path("toolId").asText())) return tool;
    return fail("Missing protected clarity capability");
  }
  void capable(String... decoders) throws Exception {
    h.register("protected", List.of("PREVIEW", "EXPORT", METHOD), decoders);
  }
  void unavailable(String route, JsonNode body, String version) throws Exception {
    var response = http.raw("POST", "/api/v1/" + route, Json.str(body).getBytes(StandardCharsets.UTF_8), "application/json", version);
    assertEquals(503, response.status(), response.json().toString());
    assertEquals("CLARITY_PROTECTED_UNAVAILABLE", response.json().at("/error/code").asText());
    assertTrue(response.json().at("/error/message").asText().contains(METHOD));
  }

  @Test void registrationAndCapabilityEndpointTrackActualLiveWorkers() throws Exception {
    assertEquals("IMPLEMENTED", capability().path("implementationState").asText());
    assertEquals("NOT_CONFIGURED", capability().path("availability").asText());
    for (List<String> caps : List.of(List.of(METHOD), List.of("PREVIEW", METHOD), List.of("EXPORT", METHOD))) {
      ObjectNode body = Json.obj().put("workerId", "invalid");
      body.set("capabilities", Json.M.valueToTree(caps));
      http.send("POST", "/internal/v1/workers/register", body, null, 400);
      assertFalse(h.jobs().workers.containsKey("invalid"));
    }
    h.register("legacy", List.of("PREVIEW", "EXPORT"), "PNG");
    assertEquals("NOT_CONFIGURED", capability().path("availability").asText());
    capable();
    assertEquals("NOT_CONFIGURED", capability().path("availability").asText());
    capable("PNG");
    assertEquals("READY", capability().path("availability").asText());
    assertTrue(capability().path("reason").asText().contains("清晰度"));
    var registered = h.jobs().workers.get("protected");
    ObjectNode invalidUpdate = Json.obj().put("workerId", "protected");
    invalidUpdate.putArray("capabilities").add("PREVIEW").add(METHOD);
    http.send("POST", "/internal/v1/workers/register", invalidUpdate, null, 400);
    assertEquals(registered, h.jobs().workers.get("protected"));
    h.jobs().workers.put("protected", new WorkerRegistry.Worker(registered.capabilities(), registered.runtime(),
        registered.decoders(), Instant.now().minusSeconds(40)));
    assertEquals("NOT_CONFIGURED", capability().path("availability").asText());
  }

  @Test void allPreviewAndExportEntrypointsRejectAtomicallyAndValidateMethod() throws Exception {
    JsonNode initial = http.readyPhoto();
    String id = initial.path("id").asText();
    var beforeInvalid = http.snapshot(id);
    for (boolean draft : List.of(false, true)) {
      ObjectNode invalid = recipe(initial, 0, true);
      ((ObjectNode) invalid.get("detail")).put("clarityMethod", "CLARITY_PROTECTED_V2");
      http.send("POST", "/api/v1/photos/" + id + (draft ? "/draft-previews" : "/revisions"),
          http.body(initial, invalid, draft), initial.path("version").asText(), 400);
      assertEquals(beforeInvalid, http.snapshot(id));
    }
    ObjectNode r = recipe(initial, .6, true);
    JsonNode photo = http.save(initial, r).path("photo");
    assertEquals(METHOD, photo.at("/currentRevision/recipe/detail/clarityMethod").asText());
    var before = http.snapshot(id);
    for (String quality : List.of("FAST", "EXACT")) {
      unavailable("photos/" + id + "/previews", Json.obj().put("revisionId", photo.path("currentRevisionId").asText()).put("previewQuality", quality), null);
      // The assistant and batch preview clients use this same draft route.
      unavailable("photos/" + id + "/draft-previews", http.body(photo, r, true).put("previewQuality", quality), photo.path("version").asText());
      assertEquals(before, http.snapshot(id));
    }
    for (String format : List.of("PNG", "JPEG")) {
      unavailable("export-batches", h.exportBody(photo, format), null);
      assertEquals(before, http.snapshot(id));
    }
    assertTrue(h.claim(R5ReshapeIntegrationTest.WORKER).isNull());
  }

  @Test void positiveVersionedTasksCannotBeClaimedByOldDowngradedOrWrongDecoderWorkers() throws Exception {
    JsonNode initial = http.readyPhoto();
    JsonNode photo = http.save(initial, recipe(initial, .6, true)).path("photo");
    for (String type : List.of("DRAFT", "PREVIEW", "EXPORT")) {
      capable("PNG");
      String jobId = type.equals("DRAFT")
          ? h.draft(photo, photo.at("/currentRevision/recipe"), "FAST").path("jobId").asText()
          : h.createJob(photo, type);
      var before = http.snapshot(photo.path("id").asText());
      assertTrue(h.claim(R5ReshapeIntegrationTest.WORKER).isNull());
      capable("RAW");
      assertTrue(h.claim("protected").isNull());
      h.register("protected", List.of("PREVIEW", "EXPORT"), "PNG");
      assertTrue(h.claim("protected").isNull());
      assertEquals(before, http.snapshot(photo.path("id").asText()));
      capable("PNG");
      JsonNode claimed = h.claim("protected");
      assertEquals(jobId, claimed.at("/job/id").asText());
      assertEquals(METHOD, claimed.at("/job/request/recipe/detail/clarityMethod").asText());
      assertEquals(.6, claimed.at("/job/request/recipe/detail/clarity").asDouble());
      h.finishCancelled(claimed);
    }
  }

  @Test void explicitZeroAndLegacyPositiveClarityCanEnqueueAndRunOnLegacyWorkers() throws Exception {
    JsonNode photo = http.readyPhoto();
    for (boolean versioned : List.of(true, false)) {
      ObjectNode r = recipe(photo, versioned ? 0 : .6, versioned);
      photo = http.save(photo, r).path("photo");
      for (String type : List.of("DRAFT", "PREVIEW", "EXPORT")) {
        String jobId = type.equals("DRAFT") ? h.draft(photo, r, "EXACT").path("jobId").asText() : h.createJob(photo, type);
        JsonNode claimed = h.claim(R5ReshapeIntegrationTest.WORKER);
        assertEquals(jobId, claimed.at("/job/id").asText());
        assertEquals(versioned, claimed.at("/job/request/recipe/detail").has("clarityMethod"));
        h.finishCancelled(claimed);
      }
    }
  }

  @Test void mixedBatchRollsBackEarlierLegacyItemWhenProtectedItemIsUnavailable() throws Exception {
    JsonNode legacy = http.readyPhoto();
    String project = legacy.path("projectId").asText();
    String boundary = "ClarityBoundary";
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    bytes.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"files\"; filename=\"second.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n").getBytes(StandardCharsets.UTF_8));
    bytes.write(http.image("JPEG"));
    bytes.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
    var imported = http.raw("POST", "/api/v1/projects/" + project + "/imports", bytes.toByteArray(), "multipart/form-data; boundary=" + boundary, null);
    assertEquals(202, imported.status());
    http.complete(h.claim(R5ReshapeIntegrationTest.WORKER));
    JsonNode second = http.get("photos/" + imported.json().at("/data/photoIds/0").asText());
    JsonNode protectedPhoto = http.save(second, recipe(second, .5, true)).path("photo");
    ObjectNode request = h.exportBody(legacy, "PNG");
    ((com.fasterxml.jackson.databind.node.ArrayNode) request.get("items")).add(Json.obj()
        .put("photoId", protectedPhoto.path("id").asText()).put("revisionId", protectedPhoto.path("currentRevisionId").asText()));
    var before = http.snapshot(legacy.path("id").asText());
    unavailable("export-batches", request, null);
    assertEquals(before, http.snapshot(legacy.path("id").asText()));
    capable("PNG", "JPEG");
    JsonNode batch = http.send("POST", "/api/v1/export-batches", request, null, 202);
    assertEquals(2, batch.path("items").size());
  }
}

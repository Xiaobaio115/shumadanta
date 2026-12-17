package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** Real Spring/Jackson/HTTP on port 0 with SQLite under @TempDir; never connects to port 8080. */
class R11FaceLandmarksHttpTest {
  @TempDir Path temp;
  R4RetouchIntegrationTest http;
  @BeforeEach void start() throws Exception { http = new R4RetouchIntegrationTest(); http.temp = temp; http.open(); }
  @AfterEach void close() { if (http != null) http.close(); }

  @Test void productionRoutesRejectNonemptyMalformedAndTrailingJsonAndAcceptFullTwentyFaceMesh() throws Exception {
    JsonNode photo = http.readyPhoto(); String photoId = photo.get("id").asText();
    String route = "/api/v1/photos/" + photoId + "/face-landmarks";
    assertNotEquals(8080, http.port);
    JsonNode caps = http.get("system/capabilities").get("tools");
    for (JsonNode tool : caps) if (tool.path("toolId").asText().equals("FACE_LANDMARKS"))
      assertEquals("UNAVAILABLE", tool.path("availability").asText());
    http.register("ANALYZE", "FACE_DETECT", "FACE_LANDMARKS");
    for (String bad : List.of("", " ", "null", "[]", "true", "1", "\"x\"", "{}{}", "{} false", "{", "{\"x\":0}",
        "{\"analysisVersion\":\"mediapipe-landmarks-v1\"}", "{\"x\":1,\"x\":1}")) {
      R4RetouchIntegrationTest.Response response = http.raw("POST", route, bad.getBytes(StandardCharsets.UTF_8), "application/json", null);
      assertEquals(400, response.status(), bad); assertTrue(response.json().hasNonNull("requestId"));
    }
    assertEquals(0, Catalog.num(http.db.one("SELECT count(*) AS n FROM job WHERE type='ANALYZE'"), "n"));
    http.send("GET", route, null, null, 404);
    JsonNode ticket = http.send("POST", route, Json.obj(), null, 202);
    assertEquals(ticket, http.send("GET", route, null, null, 200));
    JsonNode claim = http.worker("jobs/claim", Json.obj().put("workerId", R4RetouchIntegrationTest.WORKER));
    String job = claim.at("/job/id").asText(); assertEquals(ticket.get("jobId").asText(), job);
    ObjectNode metrics = R11FaceLandmarksValidationTest.metrics();
    ObjectNode detection = FaceDetectionValidationTest.detection(metrics);
    detection.put("sourceSha256", claim.at("/input/sha256").asText()).put("width", 12).put("height", 8)
        .put("detectorWidth", 12).put("detectorHeight", 8).put("truncated", true);
    ArrayNode faces = detection.putArray("faces");
    for (int i = 1; i <= 20; i++) faces.add(R11FaceLandmarksValidationTest.face(i, .9));
    ObjectNode body = Json.obj().put("attemptId", claim.get("attemptId").asText()).put("leaseToken", claim.get("leaseToken").asText());
    body.putArray("outputs"); body.set("metrics", metrics);
    String complete = "/internal/v1/jobs/" + job + "/complete";
    String duplicate = Json.str(body).replace("\"analysisMs\":12.5", "\"analysisMs\":12.5,\"analysisMs\":12.5");
    assertNotEquals(Json.str(body), duplicate);
    assertEquals(400, http.raw("POST", complete, duplicate.getBytes(StandardCharsets.UTF_8), "application/json", null).status());
    assertEquals(400, http.raw("POST", complete, (Json.str(body) + "{}").getBytes(StandardCharsets.UTF_8), "application/json", null).status());
    assertTrue(http.send("GET", route, null, null, 200).get("detection").isNull());
    http.send("POST", complete, body, null, 200); http.send("POST", complete, body, null, 200);
    JsonNode done = http.send("GET", route + "/" + job, null, null, 200);
    assertEquals("SUCCEEDED", done.get("state").asText()); assertEquals(detection, done.get("detection"));
    assertEquals(20, done.at("/detection/faces").size()); assertEquals(478, done.at("/detection/faces/19/mesh").size());
    http.send("GET", "/api/v1/photos/" + photoId + "/face-detections", null, null, 404);
    http.send("GET", "/api/v1/photos/" + photoId + "/face-detections/" + job, null, null, 404);
    assertEquals(photo, http.get("photos/" + photoId));
    String hash = Catalog.s(http.context.getBean(Catalog.class).row(photoId), "sha256");
    assertEquals(hash, http.store.hash(http.store.resolve(claim.at("/input/storageKey").asText())));
  }
}

package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static cn.digitaltart.studio.FaceDetectionValidationTest.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;

class R11FaceLandmarksValidationTest {
  static ObjectNode face(int ordinal, double confidence) {
    ObjectNode face = FaceDetectionValidationTest.face(ordinal, confidence);
    ArrayNode mesh = face.putArray("mesh");
    for (int i = 0; i < 478; i++) mesh.add(Json.M.createArrayNode().add(.2 + (i % 20) * .01).add(.3 + (i / 20) * .01));
    return face;
  }

  static ObjectNode metrics() {
    ObjectNode metrics = FaceDetectionValidationTest.metrics();
    ObjectNode detection = detection(metrics);
    detection.put("version", FaceDetection.LANDMARKS_VERSION).put("modelSha256", FaceDetection.LANDMARKS_MODEL_SHA256)
        .put("detectorModelSha256", FaceDetection.MODEL_SHA256).put("skippedFaces", 0);
    detection.putArray("faces").add(face(1, .99)).add(face(2, .85));
    return metrics;
  }

  static JsonNode validate(ObjectNode metrics) {
    return FaceDetection.validate(metrics, photo(), FaceDetection.LANDMARKS_VERSION);
  }

  static Stream<Arguments> invalidLandmarks() {
    List<Arguments> cases = new ArrayList<>();
    for (String field : FaceDetection.LANDMARKS_FIELDS) {
      cases.add(invalid("R11 missing " + field, m -> detection(m).remove(field)));
      cases.add(invalid("R11 null " + field, m -> detection(m).putNull(field)));
    }
    for (String field : FaceDetection.LANDMARKS_FACE_FIELDS)
      cases.add(invalid("R11 null face " + field, m -> first(m).putNull(field)));
    for (String field : List.of("width", "height", "detectorWidth", "detectorHeight", "skippedFaces"))
      cases.add(invalid("boolean detection " + field, m -> detection(m).put(field, true)));
    for (String field : List.of("x", "y", "width", "height", "confidence"))
      cases.add(invalid("boolean face " + field, m -> first(m).put(field, false)));
    for (String field : List.of("analysisMs", "decodeMs", "renderMs", "encodeMs", "totalMs", "peakRssBytes"))
      cases.add(invalid("boolean metric " + field, m -> m.put(field, true)));
    cases.addAll(List.of(
        invalid("missing mesh", m -> first(m).remove("mesh")),
        invalid("legacy version", m -> detection(m).put("version", FaceDetection.VERSION)),
        invalid("legacy model", m -> detection(m).put("modelSha256", FaceDetection.MODEL_SHA256)),
        invalid("uppercase bundle hash", m -> detection(m).put("modelSha256", FaceDetection.LANDMARKS_MODEL_SHA256.toUpperCase(Locale.ROOT))),
        invalid("wrong detector hash", m -> detection(m).put("detectorModelSha256", FaceDetection.LANDMARKS_MODEL_SHA256)),
        invalid("uppercase detector hash", m -> detection(m).put("detectorModelSha256", FaceDetection.MODEL_SHA256.toUpperCase(Locale.ROOT))),
        invalid("negative skipped", m -> detection(m).put("skippedFaces", -1)),
        invalid("too many skipped", m -> detection(m).put("skippedFaces", 21)),
        invalid("fractional skipped", m -> detection(m).put("skippedFaces", 1.0)),
        invalid("string skipped", m -> detection(m).put("skippedFaces", "1")),
        invalid("overflow skipped", m -> detection(m).put("skippedFaces", Long.MAX_VALUE)),
        invalid("faces plus skipped above 20", m -> detection(m).put("skippedFaces", 19)),
        invalid("truncated total below 20", m -> detection(m).put("truncated", true).put("skippedFaces", 17)),
        invalid("second scale is not first", m -> detection(m).put("detectorWidth", 640).put("detectorHeight", 426)),
        invalid("distorted detector aspect", m -> detection(m).put("detectorHeight", 854)),
        invalid("mesh object", m -> first(m).set("mesh", Json.obj())),
        invalid("five points are not mesh", m -> first(m).set("mesh", first(m).get("landmarks"))),
        invalid("477 points", m -> ((ArrayNode) first(m).get("mesh")).remove(477)),
        invalid("479 points", m -> ((ArrayNode) first(m).get("mesh")).add(Json.M.createArrayNode().add(0).add(1))),
        invalid("mesh point object", m -> ((ArrayNode) first(m).get("mesh")).set(0, Json.obj().put("x", .2).put("y", .3))),
        invalid("mesh point null", m -> ((ArrayNode) first(m).get("mesh")).set(477, NullNode.instance)),
        invalid("mesh point one coordinate", m -> ((ArrayNode) first(m).at("/mesh/0")).remove(1)),
        invalid("mesh point xyz", m -> ((ArrayNode) first(m).at("/mesh/0")).add(0)),
        invalid("mesh negative", m -> ((ArrayNode) first(m).at("/mesh/0")).set(0, DoubleNode.valueOf(-.00001))),
        invalid("mesh beyond edge", m -> ((ArrayNode) first(m).at("/mesh/477")).set(1, DoubleNode.valueOf(1.00001))),
        invalid("mesh nonfinite", m -> ((ArrayNode) first(m).at("/mesh/200")).set(0, DoubleNode.valueOf(Double.NaN))),
        invalid("mesh infinite", m -> ((ArrayNode) first(m).at("/mesh/200")).set(1, DoubleNode.valueOf(Double.POSITIVE_INFINITY))),
        invalid("mesh string", m -> ((ArrayNode) first(m).at("/mesh/0")).set(0, TextNode.valueOf("0.5"))),
        invalid("mesh boolean", m -> ((ArrayNode) first(m).at("/mesh/0")).set(1, BooleanNode.TRUE)),
        invalid("landmark boolean", m -> ((ArrayNode) first(m).at("/landmarks/0")).set(1, BooleanNode.FALSE)),
        invalid("mesh fake confidence", m -> first(m).put("meshConfidence", .99))));
    return Stream.concat(FaceDetectionValidationTest.invalidResults(), cases.stream());
  }

  @ParameterizedTest(name = "{0}") @MethodSource("invalidLandmarks")
  void rejectsMalformedR11Results(String label, Consumer<ObjectNode> mutation) {
    ObjectNode metrics = metrics(); mutation.accept(metrics);
    assertEquals(400, assertThrows(ApiException.class, () -> validate(metrics), label).status);
  }

  @ParameterizedTest @CsvSource({"0,0,false", "0,20,false", "0,20,true", "20,0,false", "20,0,true",
      "1,19,true", "19,1,true", "2,18,true", "2,17,false"})
  void candidateBudgetCountsSkippedFacesAndRenumbersSurvivors(int count, int skipped, boolean truncated) {
    ObjectNode metrics = metrics(), detection = detection(metrics);
    detection.put("skippedFaces", skipped).put("truncated", truncated);
    ArrayNode faces = detection.putArray("faces");
    for (int i = 1; i <= count; i++) faces.add(face(i, .85));
    ObjectNode before = metrics.deepCopy();
    assertEquals(before.get("faceDetection"), validate(metrics));
    assertEquals(before, metrics);
  }

  @Test void acceptsBoundaryCoordinatesAndSupervisorMetricsWithoutMutatingThem() {
    ObjectNode metrics = metrics();
    first(metrics).put("x", 0).put("y", 0).put("width", 1).put("height", 1).put("confidence", 1);
    for (String points : List.of("landmarks", "mesh"))
      ((ArrayNode) first(metrics).get(points)).set(0, Json.M.createArrayNode().add(0).add(1));
    for (String key : List.of("analysisMs", "decodeMs", "renderMs", "encodeMs", "totalMs")) metrics.put(key, 0);
    metrics.put("peakRssBytes", 8L * 1024 * 1024 * 1024);
    ObjectNode before = metrics.deepCopy();
    assertEquals(before.get("faceDetection"), validate(metrics)); assertEquals(before, metrics);
  }

  @ParameterizedTest @CsvSource({"12,8,12,8", "1600,2400,853,1280", "1280,1279,1280,1279", "1,4000,1,1280", "2147483647,1,1280,1"})
  void firstScaleUsesIntegerFloorAndExifNormalizedDimensions(int width, int height, int dw, int dh) {
    ObjectNode metrics = metrics(); detection(metrics).put("width", width).put("height", height).put("detectorWidth", dw).put("detectorHeight", dh);
    Map<String, Object> photo = Catalog.map("sha256", "a".repeat(64), "metadata_json",
        Json.str(Json.obj().put("width", width).put("height", height).put("orientation", 6)));
    assertEquals(width, FaceDetection.validate(metrics, photo, FaceDetection.LANDMARKS_VERSION).get("width").asInt());
    detection(metrics).put("detectorWidth", dw + 1);
    assertThrows(ApiException.class, () -> FaceDetection.validate(metrics, photo, FaceDetection.LANDMARKS_VERSION));
  }

  @Test void requestVersionControlsSchemaAndOldYunetOutputRemainsExact() {
    ObjectNode legacy = FaceDetectionValidationTest.metrics(), landmarks = metrics();
    assertEquals(legacy.get("faceDetection"), FaceDetection.validate(legacy, photo()));
    assertThrows(ApiException.class, () -> FaceDetection.validate(landmarks, photo()));
    assertThrows(ApiException.class, () -> validate(legacy));
    assertThrows(ApiException.class, () -> FaceDetection.validate(landmarks, photo(), "unknown"));
    for (String extra : List.of("skippedFaces", "detectorModelSha256")) {
      ObjectNode bad = legacy.deepCopy(); detection(bad).set(extra, detection(landmarks).get(extra));
      assertThrows(ApiException.class, () -> FaceDetection.validate(bad, photo()));
    }
    first(legacy).set("mesh", first(landmarks).get("mesh"));
    assertThrows(ApiException.class, () -> FaceDetection.validate(legacy, photo()));
    for (String version : List.of(FaceDetection.VERSION, FaceDetection.LANDMARKS_VERSION)) {
      ObjectNode request = Json.obj().put("analysisVersion", version);
      assertEquals(version, FaceDetection.validateRequest(request));
      request.put("retryOf", "x"); assertThrows(ApiException.class, () -> FaceDetection.validateRequest(request));
    }
    for (JsonNode request : List.of(Json.obj(), Json.obj().put("analysisVersion", true), Json.obj().put("analysisVersion", "unknown"), NullNode.instance))
      assertThrows(ApiException.class, () -> FaceDetection.validateRequest(request));
  }
}

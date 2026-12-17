package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;

class FaceDetectionValidationTest {
  static Map<String, Object> photo() {
    return Catalog.map("sha256", "a".repeat(64), "metadata_json", "{\"width\":2400,\"height\":1600,\"orientation\":6}");
  }

  static ObjectNode face(int ordinal, double confidence) {
    ObjectNode face = Json.obj().put("id", "face-" + ordinal).put("x", .2).put("y", .1)
        .put("width", .4).put("height", .6).put("confidence", confidence);
    ArrayNode points = face.putArray("landmarks");
    for (int i = 0; i < 5; i++) points.add(Json.M.createArrayNode().add(.3 + i * .02).add(.3));
    return face;
  }

  static ObjectNode metrics() {
    ObjectNode detection = Json.obj().put("version", FaceDetection.VERSION)
        .put("sourceSha256", "a".repeat(64)).put("modelSha256", FaceDetection.MODEL_SHA256)
        .put("width", 2400).put("height", 1600).put("detectorWidth", 1280).put("detectorHeight", 853)
        .put("truncated", false);
    detection.putArray("faces").add(face(1, .99)).add(face(2, .85));
    return Json.obj().put("analysisMs", 12.5).put("decoderVersion", "cpu-m1").set("faceDetection", detection);
  }

  static ObjectNode detection(ObjectNode metrics) { return (ObjectNode) metrics.get("faceDetection"); }
  static ObjectNode first(ObjectNode metrics) { return (ObjectNode) metrics.at("/faceDetection/faces/0"); }
  static Arguments invalid(String label, Consumer<ObjectNode> mutation) { return Arguments.of(label, mutation); }

  static Stream<Arguments> invalidResults() {
    List<Arguments> cases = new ArrayList<>();
    for (String field : FaceDetection.FIELDS) cases.add(invalid("missing detection " + field, m -> detection(m).remove(field)));
    for (String field : FaceDetection.FACE_FIELDS) cases.add(invalid("missing face " + field, m -> first(m).remove(field)));
    cases.addAll(List.of(
        invalid("unknown metric", m -> m.put("analysis", "old-culling")),
        invalid("missing timing", m -> m.remove("analysisMs")),
        invalid("negative timing", m -> m.put("analysisMs", -1)),
        invalid("text timing", m -> m.put("analysisMs", "12")),
        invalid("nonfinite timing", m -> m.put("analysisMs", Double.NaN)),
        invalid("unknown decoder", m -> m.put("decoderVersion", "cpu-m2")),
        invalid("missing decoder", m -> m.remove("decoderVersion")),
        invalid("invalid optional timing", m -> m.put("decodeMs", Double.POSITIVE_INFINITY)),
        invalid("negative RSS", m -> m.put("peakRssBytes", -1)),
        invalid("fractional RSS", m -> m.put("peakRssBytes", 1.5)),
        invalid("oversized RSS", m -> m.put("peakRssBytes", 8L * 1024 * 1024 * 1024 + 1)),
        invalid("overflow RSS", m -> m.put("peakRssBytes", new java.math.BigInteger("18446744073709551616"))),
        invalid("unknown detection field", m -> detection(m).put("skinMask", true)),
        invalid("wrong version", m -> detection(m).put("version", CullingAnalysis.VERSION)),
        invalid("wrong source", m -> detection(m).put("sourceSha256", "b".repeat(64))),
        invalid("uppercase source", m -> detection(m).put("sourceSha256", "A".repeat(64))),
        invalid("wrong model", m -> detection(m).put("modelSha256", "a".repeat(64))),
        invalid("uppercase model", m -> detection(m).put("modelSha256", FaceDetection.MODEL_SHA256.toUpperCase(Locale.ROOT))),
        invalid("unoriented width", m -> detection(m).put("width", 1600)),
        invalid("zero dimension", m -> detection(m).put("height", 0)),
        invalid("float dimension", m -> detection(m).put("width", 2400.0)),
        invalid("overflow dimension", m -> detection(m).put("width", Long.MAX_VALUE)),
        invalid("zero detector dimension", m -> detection(m).put("detectorWidth", 0)),
        invalid("oversized detector", m -> detection(m).put("detectorHeight", 1281)),
        invalid("nonboolean truncation", m -> detection(m).put("truncated", "false")),
        invalid("inconsistent truncation", m -> detection(m).put("truncated", true)),
        invalid("faces object", m -> detection(m).set("faces", Json.obj())),
        invalid("too many faces", m -> { ArrayNode faces = detection(m).putArray("faces"); for (int i = 1; i <= 21; i++) faces.add(face(i, .9)); }),
        invalid("duplicate ID", m -> ((ObjectNode) m.at("/faceDetection/faces/1")).put("id", "face-1")),
        invalid("skipped ID", m -> first(m).put("id", "face-2")),
        invalid("unsorted confidence", m -> first(m).put("confidence", .85 - .00001)),
        invalid("ascending confidence", m -> { first(m).put("confidence", .9); ((ObjectNode) m.at("/faceDetection/faces/1")).put("confidence", .99); }),
        invalid("too high confidence", m -> first(m).put("confidence", 1.01)),
        invalid("zero box", m -> first(m).put("width", 0)),
        invalid("negative box", m -> first(m).put("height", -.01)),
        invalid("box outside right", m -> first(m).put("x", .8)),
        invalid("box outside bottom", m -> first(m).put("y", .8)),
        invalid("coordinate string", m -> first(m).put("x", "0.2")),
        invalid("coordinate infinity", m -> first(m).put("x", Double.POSITIVE_INFINITY)),
        invalid("coordinate nan", m -> first(m).put("y", Double.NaN)),
        invalid("unknown face field", m -> first(m).put("identity", "person")),
        invalid("missing point", m -> ((ArrayNode) first(m).get("landmarks")).remove(0)),
        invalid("extra point", m -> ((ArrayNode) first(m).get("landmarks")).add(Json.M.createArrayNode().add(.2).add(.2))),
        invalid("point object", m -> ((ArrayNode) first(m).get("landmarks")).set(0, Json.obj().put("x", .2).put("y", .2))),
        invalid("point triple", m -> ((ArrayNode) first(m).at("/landmarks/0")).add(.2)),
        invalid("point outside image", m -> ((ArrayNode) first(m).at("/landmarks/0")).set(0, DoubleNode.valueOf(1.1))),
        invalid("point nan", m -> ((ArrayNode) first(m).at("/landmarks/0")).set(1, DoubleNode.valueOf(Double.NaN))),
        invalid("point null", m -> ((ArrayNode) first(m).at("/landmarks/0")).set(1, NullNode.instance))));
    return cases.stream();
  }

  @ParameterizedTest(name = "{0}") @MethodSource("invalidResults")
  void rejectsMalformedResults(String label, Consumer<ObjectNode> mutation) {
    ObjectNode metrics = metrics(); mutation.accept(metrics);
    ApiException failure = assertThrows(ApiException.class, () -> FaceDetection.validate(metrics, photo()), label);
    assertEquals(400, failure.status);
  }

  @Test void acceptsEmptyFacesBoundaryBoxesAndSupervisorMetricsWithoutChangingResult() {
    ObjectNode metrics = metrics();
    ObjectNode face = first(metrics);
    face.put("x", 0).put("y", 0).put("width", 1).put("height", 1).put("confidence", 1);
    ((ArrayNode) face.at("/landmarks/0")).set(0, IntNode.valueOf(0));
    ((ArrayNode) face.at("/landmarks/0")).set(1, IntNode.valueOf(1));
    for (String timing : List.of("decodeMs", "renderMs", "encodeMs", "totalMs")) metrics.put(timing, 0);
    metrics.put("peakRssBytes", 8L * 1024 * 1024 * 1024);
    ObjectNode before = metrics.deepCopy();
    assertEquals(before.get("faceDetection"), FaceDetection.validate(metrics, photo()));
    assertEquals(before, metrics);
    detection(metrics).putArray("faces");
    metrics.remove("peakRssBytes");
    assertTrue(FaceDetection.validate(metrics, photo()).get("faces").isEmpty());
  }

  @Test void acceptsExactlyTwentyIncludingTiesWithEitherTruncationState() {
    ObjectNode metrics = metrics(); ArrayNode faces = detection(metrics).putArray("faces");
    for (int i = 1; i <= 20; i++) faces.add(face(i, .9));
    assertEquals(20, FaceDetection.validate(metrics, photo()).get("faces").size());
    detection(metrics).put("truncated", true);
    assertTrue(FaceDetection.validate(metrics, photo()).get("truncated").asBoolean());
  }

  @Test void rejectsDetectorUpscalingAndDoesNotApplyExifOrientationTwice() {
    ObjectNode metrics = metrics();
    Map<String, Object> small = Catalog.map("sha256", "a".repeat(64), "metadata_json", "{\"width\":12,\"height\":8,\"orientation\":6}");
    detection(metrics).put("width", 12).put("height", 8).put("detectorWidth", 12).put("detectorHeight", 8);
    assertEquals(12, FaceDetection.validate(metrics, small).get("width").asInt());
    detection(metrics).put("detectorWidth", 13);
    assertThrows(ApiException.class, () -> FaceDetection.validate(metrics, small));
  }
}

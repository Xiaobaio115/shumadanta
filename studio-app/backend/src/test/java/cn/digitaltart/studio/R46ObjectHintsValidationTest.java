package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static cn.digitaltart.studio.R15ObjectSelectionTest.points;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class R46ObjectHintsValidationTest {
  static ObjectNode request() {
    ObjectNode body = Json.obj().put("analysisVersion", ObjectSelection.VERSION_V3);
    body.set("points", points(.1, .1, .9, .1, .9, .9, .1, .9));
    body.putArray("hints").add(hint("foreground", .2, .2, .001))
        .add(hint("background", .4, .4, .05));
    return body;
  }

  static ObjectNode hint(String kind, double x, double y, double radius) {
    return Json.obj().put("kind", kind).put("x", x).put("y", y).put("radius", radius);
  }

  @ParameterizedTest @ValueSource(ints = {1, 32})
  void acceptsInclusiveHintCountAndNumericBounds(int count) {
    ObjectNode body = request();
    ArrayNode hints = body.putArray("hints");
    for (int i = 0; i < count; i++)
      hints.add(hint(i % 2 == 0 ? "foreground" : "background", i % 2, 1 - i % 2, i % 2 == 0 ? .001 : .05));
    assertSame(body, ObjectSelection.validateRequest(body));
    assertSame(body, ObjectSelection.validateAnalysisRequest(body));
  }

  @ParameterizedTest
  @ValueSource(strings = {"missing", "null", "object", "empty", "tooMany", "nullHint", "arrayHint",
      "extraField", "missingKind", "badKind", "uppercaseKind", "numericKind", "missingX", "missingY", "missingRadius",
      "nullX", "textX", "booleanY", "textRadius", "negativeX", "largeX", "negativeY", "largeY",
      "smallRadius", "largeRadius", "nanX", "infiniteY", "infiniteRadius"})
  void rejectsMalformedHintsInPublicAndInternalRequests(String invalidCase) {
    ObjectNode body = request();
    ArrayNode hints = (ArrayNode) body.path("hints");
    ObjectNode first = (ObjectNode) hints.get(0);
    switch (invalidCase) {
      case "missing" -> body.remove("hints");
      case "null" -> body.putNull("hints");
      case "object" -> body.putObject("hints");
      case "empty" -> hints.removeAll();
      case "tooMany" -> { while (hints.size() < 33) hints.add(first.deepCopy()); }
      case "nullHint" -> hints.set(0, NullNode.instance);
      case "arrayHint" -> hints.set(0, Json.M.createArrayNode());
      case "extraField" -> first.put("pressure", 1);
      case "missingKind" -> first.remove("kind");
      case "badKind" -> first.put("kind", "erase");
      case "uppercaseKind" -> first.put("kind", "Foreground");
      case "numericKind" -> first.put("kind", 1);
      case "missingX" -> first.remove("x");
      case "missingY" -> first.remove("y");
      case "missingRadius" -> first.remove("radius");
      case "nullX" -> first.putNull("x");
      case "textX" -> first.put("x", "0.2");
      case "booleanY" -> first.put("y", true);
      case "textRadius" -> first.put("radius", "0.01");
      case "negativeX" -> first.put("x", -.0001);
      case "largeX" -> first.put("x", 1.0001);
      case "negativeY" -> first.put("y", -.0001);
      case "largeY" -> first.put("y", 1.0001);
      case "smallRadius" -> first.put("radius", .000999);
      case "largeRadius" -> first.put("radius", .050001);
      case "nanX" -> first.put("x", Double.NaN);
      case "infiniteY" -> first.put("y", Double.POSITIVE_INFINITY);
      case "infiniteRadius" -> first.put("radius", Double.NEGATIVE_INFINITY);
      default -> fail(invalidCase);
    }
    ApiException external = assertThrows(ApiException.class, () -> ObjectSelection.validateRequest(body));
    ApiException internal = assertThrows(ApiException.class, () -> ObjectSelection.validateAnalysisRequest(body));
    assertEquals(400, external.status);
    assertEquals("INVALID_OBJECT_HINTS", external.code);
    assertEquals(external.code, internal.code);
  }

  @ParameterizedTest
  @ValueSource(strings = {"extra", "holes", "version", "missingPoints", "missingVersion", "unknownVersion", "nonFinitePoint", "smallArea", "selfIntersection"})
  void v3EnvelopeAndRoughOutlineStayStrict(String invalidCase) {
    ObjectNode body = request();
    switch (invalidCase) {
      case "extra" -> body.put("mask", "unexpected");
      case "holes" -> body.putArray("holes");
      case "version" -> body.put("version", ObjectSelection.VERSION_V3);
      case "missingPoints" -> body.remove("points");
      case "missingVersion" -> body.remove("analysisVersion");
      case "unknownVersion" -> body.put("analysisVersion", "grabcut-object-v99");
      case "nonFinitePoint" -> ((ArrayNode) body.path("points").get(0)).set(0, DoubleNode.valueOf(Double.NaN));
      case "smallArea" -> body.set("points", points(0, 0, .002, 0, .002, .002, 0, .002));
      case "selfIntersection" -> body.set("points", points(.1, .1, .9, .9, .1, .9, .9, .1));
      default -> fail(invalidCase);
    }
    assertThrows(ApiException.class, () -> ObjectSelection.validateRequest(body));
    assertThrows(ApiException.class, () -> ObjectSelection.validateAnalysisRequest(body));
  }

  @ParameterizedTest @ValueSource(strings = {ObjectSelection.VERSION, ObjectSelection.VERSION_V2})
  void oldRequestSchemasRejectHintsAndKeepTheirPublicEnvelopes(String version) {
    ObjectNode internal = request().put("analysisVersion", version);
    internal.remove("hints");
    ObjectNode external = internal.deepCopy();
    if (ObjectSelection.VERSION.equals(version)) {
      external.remove("analysisVersion");
      external.put("version", version);
      assertThrows(ApiException.class, () -> ObjectSelection.validateRequest(internal));
    }
    assertDoesNotThrow(() -> ObjectSelection.validateRequest(external));
    assertDoesNotThrow(() -> ObjectSelection.validateAnalysisRequest(internal));
    for (JsonNode hints : new JsonNode[] {NullNode.instance, Json.M.createArrayNode(), request().path("hints")}) {
      external.set("hints", hints);
      internal.set("hints", hints);
      assertThrows(ApiException.class, () -> ObjectSelection.validateRequest(external));
      assertThrows(ApiException.class, () -> ObjectSelection.validateAnalysisRequest(internal));
    }
  }
}

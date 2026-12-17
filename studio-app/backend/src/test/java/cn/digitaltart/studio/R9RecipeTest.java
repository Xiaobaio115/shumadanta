package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;

class R9RecipeTest {
  static final String MASK = "/localAdjustments/0/mask";
  static ObjectNode mask() {
    return (ObjectNode) Json.read("""
        {"kind":"PROTECTED_RADIAL","version":1,"x1":0.2,"y1":0.1,"x2":0.7,"y2":0.8,"feather":0.5,"inverted":false,"protection":1,
        "features":[{"id":"eye-1","x":0.3,"y":0.32,"rx":0.16,"ry":0.11,"angle":0,"enabled":true},
        {"id":"eye-2","x":0.7,"y":0.32,"rx":0.16,"ry":0.11,"angle":0,"enabled":true},
        {"id":"mouth","x":0.5,"y":0.74,"rx":0.2,"ry":0.1,"angle":0,"enabled":true}]}
        """);
  }
  static ObjectNode layer(String kind) {
    ObjectNode layer = R3RecipeTest.brushLayer("protected").put("kind", kind);
    switch (kind) {
      case "LOCAL_EXPOSURE" -> { layer.remove("params"); layer.put("exposureEv", .5); }
      case "LOCAL_RETOUCH" -> layer.set("params", Json.obj().put("amount", .5).put("radius", .006).put("detailProtection", .5));
      case "LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL" -> layer = R6RecipeTest.layer(kind).put("id", "protected");
      case "LOCAL_COLOR" -> { }
      default -> throw new IllegalArgumentException(kind);
    }
    layer.set("mask", mask());
    return layer;
  }
  static ObjectNode recipe() {
    ObjectNode r = new Recipe().defaults("photo", "hash", 1);
    r.putArray("localAdjustments").add(layer("LOCAL_RETOUCH"));
    return r;
  }
  static ObjectNode normalize(JsonNode r) { return new Recipe().normalize(r, "photo", "hash", 1); }
  static String location(String pointer) {
    return pointer.substring(1).replaceAll("/([0-9]+)", "[$1]").replace('/', '.');
  }
  static void rejected(ObjectNode r, String pointer) {
    ApiException e = assertThrows(ApiException.class, () -> normalize(r));
    assertEquals(400, e.status);
    assertEquals("INVALID_REQUEST", e.code);
    assertTrue(e.getMessage().contains(location(pointer)), e.getMessage());
  }

  @ParameterizedTest
  @ValueSource(strings = {"LOCAL_EXPOSURE", "LOCAL_COLOR", "LOCAL_RETOUCH", "LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"})
  void everyLayerAndBackgroundReferenceRoundTripsWithoutChangingFeatureCoordinates(String kind) {
    ObjectNode r = recipe(); r.putArray("localAdjustments").add(layer(kind));
    ((ObjectNode) r.at("/localAdjustments/0")).put("enabled", false);
    ObjectNode m = (ObjectNode) r.at(MASK);
    m.put("x1", .01).put("y1", .2).put("x2", .99).put("y2", .3).put("inverted", true).put("protection", 0);
    ((ObjectNode) m.at("/features/0")).put("x", 0).put("y", 1).put("rx", 1).put("ry", .01).put("angle", -180).put("enabled", false);
    ((ObjectNode) m.at("/features/1")).put("x", 1).put("y", 0).put("rx", .01).put("ry", 1).put("angle", 180);
    for (String mode : List.of("KEEP", "TRANSPARENT", "SOLID")) {
      ObjectNode background = r.putObject("background").put("mode", mode).putNull("backgroundBlobId");
      if (mode.equals("KEEP")) background.putNull("foregroundMaskId");
      else background.put("foregroundMaskId", "protected");
      if (mode.equals("SOLID")) background.put("color", "#aBc123");
      String before = Json.canonical(r);
      ObjectNode result = normalize(r);
      assertEquals(before, Json.canonical(r));
      for (String key : List.of("x1", "y1", "x2", "y2", "feather", "protection"))
        assertEquals(m.get(key).asDouble(), result.at(MASK).get(key).asDouble());
      for (int i = 0; i < 3; i++) {
        JsonNode original = m.get("features").get(i), actual = result.at(MASK).get("features").get(i);
        for (String key : List.of("x", "y", "rx", "ry", "angle")) assertEquals(original.get(key).asDouble(), actual.get(key).asDouble());
        for (String key : List.of("id", "enabled")) assertEquals(original.get(key), actual.get(key));
      }
      assertEquals(result, normalize(result));
      assertTrue(Recipe.requiresFaceProtection(result));
      assertEquals(1, result.get("localAdjustments").size());
    }
  }

  static Stream<Arguments> invalidFields() {
    List<Arguments> cases = new ArrayList<>();
    for (String key : List.of("x1", "y1", "x2", "y2", "feather", "protection")) {
      for (JsonNode value : R6RecipeTest.nonNumbers()) cases.add(Arguments.of(MASK + "/" + key, value));
      cases.add(Arguments.of(MASK + "/" + key, DoubleNode.valueOf(-.00001)));
      cases.add(Arguments.of(MASK + "/" + key, DoubleNode.valueOf(1.00001)));
    }
    for (int i = 0; i < 3; i++) for (String key : List.of("x", "y", "rx", "ry", "angle")) {
      String at = MASK + "/features/" + i + "/" + key;
      for (JsonNode value : R6RecipeTest.nonNumbers()) cases.add(Arguments.of(at, value));
      double min = key.equals("angle") ? -180 : key.startsWith("r") ? .01 : 0;
      double max = key.equals("angle") ? 180 : 1;
      cases.add(Arguments.of(at, DoubleNode.valueOf(min - .00001)));
      cases.add(Arguments.of(at, DoubleNode.valueOf(max + .00001)));
    }
    for (JsonNode value : List.of(NullNode.instance, BooleanNode.TRUE, TextNode.valueOf("1"),
        DoubleNode.valueOf(1), Json.read("1e0"), IntNode.valueOf(0), IntNode.valueOf(2), Json.read("4294967297"), Json.obj(), Json.M.createArrayNode()))
      cases.add(Arguments.of(MASK + "/version", value));
    for (String at : List.of(MASK + "/inverted", MASK + "/features/0/enabled", MASK + "/features/1/enabled", MASK + "/features/2/enabled"))
      for (JsonNode value : List.of(IntNode.valueOf(0), IntNode.valueOf(1), TextNode.valueOf("true"), NullNode.instance, Json.obj(), Json.M.createArrayNode()))
        cases.add(Arguments.of(at, value));
    for (JsonNode value : List.of(NullNode.instance, BooleanNode.TRUE, Json.obj(), TextNode.valueOf("features"),
        Json.M.createArrayNode(), Json.M.createArrayNode().add(mask().at("/features/0")),
        ((ArrayNode) mask().get("features")).add(mask().at("/features/0")))) cases.add(Arguments.of(MASK + "/features", value));
    for (int i = 0; i < 3; i++) {
      String at = MASK + "/features/" + i;
      for (JsonNode value : List.of(NullNode.instance, BooleanNode.FALSE, Json.M.createArrayNode(), IntNode.valueOf(1))) cases.add(Arguments.of(at, value));
      for (JsonNode value : List.of(TextNode.valueOf(""), TextNode.valueOf("eye-3"), TextNode.valueOf(" mouth"), TextNode.valueOf("EYE-1"), NullNode.instance, IntNode.valueOf(1))) cases.add(Arguments.of(at + "/id", value));
    }
    cases.add(Arguments.of(MASK + "/features/1/id", TextNode.valueOf("eye-1")));
    cases.add(Arguments.of(MASK + "/features/0/id", TextNode.valueOf("eye-2")));
    return cases.stream();
  }

  @ParameterizedTest(name = "{index}: reject {0} = {1}")
  @MethodSource("invalidFields")
  void strictTypesRangesOrderAndVersionsEvenWhenDisabled(String pointer, JsonNode value) {
    ObjectNode r = recipe();
    ((ObjectNode) r.at("/localAdjustments/0")).put("enabled", false);
    ((ObjectNode) r.at(MASK)).put("protection", 0);
    for (JsonNode feature : r.at(MASK + "/features")) ((ObjectNode) feature).put("enabled", false);
    R3RecipeTest.replace(r, pointer, value);
    rejected(r, pointer);
  }

  @Test
  void requiresExactFieldsAtMaskAndEveryFeature() {
    for (String at : List.of(MASK, MASK + "/features/0", MASK + "/features/1", MASK + "/features/2")) {
      List<String> fields = new ArrayList<>(); recipe().at(at).fieldNames().forEachRemaining(fields::add);
      for (String key : fields) {
        ObjectNode r = recipe(); ((ObjectNode) r.at(at)).remove(key); rejected(r, at + "/" + key);
      }
      ObjectNode r = recipe(); ((ObjectNode) r.at(at)).put("future", true); rejected(r, at + "/future");
    }
  }

  @Test
  void radialBoundsAndEightLayersAndBrushPointBudgetsStayInForce() {
    for (String axis : List.of("x", "y")) {
      ObjectNode r = recipe(); ObjectNode m = (ObjectNode) r.at(MASK);
      m.put(axis + "1", .5).put(axis + "2", .51); assertDoesNotThrow(() -> normalize(r));
      for (double end : List.of(.509, .5, .49)) { m.put(axis + "2", end); rejected(r, MASK); }
    }
    ObjectNode r = recipe(); ArrayNode layers = (ArrayNode) r.get("localAdjustments");
    for (int i = 1; i < 8; i++) layers.add(layer("LOCAL_EXPOSURE").put("id", "layer-" + i));
    assertEquals(8, normalize(r).get("localAdjustments").size());
    layers.add(layer("LOCAL_EXPOSURE").put("id", "too-many")); rejected(r, "/localAdjustments");
    layers.removeAll(); layers.add(layer("LOCAL_RETOUCH"));
    for (int i = 0; i < 4; i++) layers.add(R3RecipeTest.budgetLayer("brush-" + i, 8, 256));
    assertDoesNotThrow(() -> normalize(r));
    layers.add(R3RecipeTest.budgetLayer("overflow", 1, 1));
    ApiException e = assertThrows(ApiException.class, () -> normalize(r));
    assertTrue(e.getMessage().contains("8192"));
  }

  @Test
  void legacyMasksDoNotGainProtectionFieldsOrRequireNewCapability() {
    for (String kind : List.of("RADIAL", "LINEAR", "BRUSH")) {
      ObjectNode r = recipe(); ObjectNode m = kind.equals("BRUSH") ? (ObjectNode) R3RecipeTest.brushLayer("b").get("mask") : mask();
      if (!kind.equals("BRUSH")) { m.put("kind", kind); m.remove(List.of("version", "protection", "features")); }
      else for (JsonNode stroke : m.get("strokes"))
        for (String key : List.of("hardness", "opacity")) ((ObjectNode) stroke).put(key, stroke.get(key).asDouble());
      ((ObjectNode) r.at("/localAdjustments/0")).set("mask", m);
      assertEquals(Json.canonical(m), Json.canonical(normalize(r).at(MASK)));
      assertFalse(Recipe.requiresFaceProtection(normalize(r)));
      m.put("protection", 0); rejected(r, MASK + "/protection");
    }
  }
}

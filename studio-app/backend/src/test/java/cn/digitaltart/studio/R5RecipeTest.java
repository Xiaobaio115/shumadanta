package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;

class R5RecipeTest {
  final Recipe recipes = new Recipe();
  static final String AT = "geometry.manualControlPoints[0]";

  static ObjectNode point(String id) {
    return Json.obj().put("id", id).put("kind", "TRANSLATE").put("version", 1).put("enabled", true)
        .put("x", .5).put("y", .5).put("dx", .03).put("dy", .04).put("radius", .2).put("strength", .5);
  }

  static ObjectNode recipe() {
    ObjectNode recipe = new Recipe().defaults("photo", "source-hash", 6);
    ((ObjectNode) recipe.get("geometry")).putArray("manualControlPoints").add(point("warp-1"));
    return recipe;
  }

  static ObjectNode first(ObjectNode input) { return (ObjectNode) input.at("/geometry/manualControlPoints/0"); }
  ObjectNode normalize(JsonNode input) { return recipes.normalize(input, "photo", "source-hash", 6); }
  void rejected(ObjectNode input, String location) {
    ApiException e = assertThrows(ApiException.class, () -> normalize(input), Json.str(input));
    assertEquals(400, e.status);
    assertEquals("INVALID_REQUEST", e.code);
    assertTrue(e.getMessage().contains(location), e.getMessage());
  }

  @ParameterizedTest
  @CsvSource({"x,0", "x,1", "y,0", "y,1", "dx,-0.15", "dx,0.15", "dy,-0.15", "dy,0.15",
      "radius,0.02", "radius,0.5", "strength,0", "strength,1"})
  void inclusiveBoundsAndIntegerNumericInputsAreAccepted(String key, double value) {
    ObjectNode input = recipe();
    first(input).put("dx", 0).put("dy", 0).put("radius", .5).put(key, value);
    ObjectNode before = input.deepCopy(), normalized = normalize(input);
    assertEquals(value, normalized.at("/geometry/manualControlPoints/0/" + key).doubleValue());
    assertEquals(before, input);
    assertEquals(normalized, normalize(normalized));
    assertEquals("source-hash", normalized.at("/source/originalSha256").asText());
  }

  static Stream<Arguments> invalidNumbers() {
    List<Arguments> cases = new ArrayList<>();
    for (String key : List.of("x", "y", "dx", "dy", "radius", "strength")) {
      double min = key.equals("radius") ? .02 : Set.of("dx", "dy").contains(key) ? -.15 : 0;
      double max = key.equals("radius") ? .5 : Set.of("dx", "dy").contains(key) ? .15 : 1;
      for (JsonNode value : List.of(BooleanNode.TRUE, BooleanNode.FALSE, NullNode.instance,
          TextNode.valueOf("0.05"), Json.obj(), Json.M.createArrayNode(), DoubleNode.valueOf(min - .000000001),
          DoubleNode.valueOf(max + .000000001), DoubleNode.valueOf(Double.NaN),
          DoubleNode.valueOf(Double.POSITIVE_INFINITY), DoubleNode.valueOf(Double.NEGATIVE_INFINITY)))
        cases.add(Arguments.of(key, value));
    }
    return cases.stream();
  }

  @ParameterizedTest(name = "{0} rejects {1}")
  @MethodSource("invalidNumbers")
  void rejectsInvalidNumbersEvenInDisabledZeroStrengthPoints(String key, JsonNode value) {
    ObjectNode input = recipe();
    first(input).put("enabled", false).put("strength", 0).set(key, value);
    rejected(input, AT + "." + key);
  }

  @ParameterizedTest
  @ValueSource(strings = {"id", "kind", "version", "enabled", "x", "y", "dx", "dy", "radius", "strength"})
  void everyControlPointFieldIsRequired(String key) {
    ObjectNode input = recipe();
    first(input).remove(key);
    rejected(input, AT + "." + key);
  }

  @ParameterizedTest
  @ValueSource(strings = {"0", "2", "-1", "1.0", "1e0", "4294967297", "\"1\"", "true", "null"})
  void versionIsExactlyIntegralOne(String raw) {
    ObjectNode input = recipe();
    first(input).set("version", Json.read(raw));
    rejected(input, AT + ".version");
  }

  @Test
  void idsKindsAndBooleansAreStrictAndUnknownFieldsAreNeverDiscarded() {
    for (JsonNode id : List.of(NullNode.instance, BooleanNode.TRUE, IntNode.valueOf(1),
        TextNode.valueOf(""), TextNode.valueOf(" \t\r\n"), TextNode.valueOf("\u0085\u00a0\u3000"),
        TextNode.valueOf("x".repeat(101)), TextNode.valueOf("😀".repeat(101)))) {
      ObjectNode input = recipe();
      first(input).set("id", id);
      rejected(input, AT + ".id");
    }
    for (JsonNode kind : List.of(TextNode.valueOf("translate"), TextNode.valueOf("TRANSLATE "),
        TextNode.valueOf("SCALE"), TextNode.valueOf(""), BooleanNode.TRUE, IntNode.valueOf(1), NullNode.instance)) {
      ObjectNode input = recipe();
      first(input).set("kind", kind);
      rejected(input, AT + ".kind");
    }
    for (JsonNode enabled : List.of(TextNode.valueOf("false"), IntNode.valueOf(0), NullNode.instance,
        Json.obj(), Json.M.createArrayNode())) {
      ObjectNode input = recipe();
      first(input).set("enabled", enabled);
      rejected(input, AT + ".enabled");
    }
    ObjectNode input = recipe();
    first(input).put("futureWarp", 1);
    rejected(input, AT + ".futureWarp");
  }

  @Test
  void geometryAndPointContainersRequireCompleteExactShapes() {
    for (JsonNode wrong : List.of(NullNode.instance, BooleanNode.FALSE, IntNode.valueOf(0),
        TextNode.valueOf("[]"), Json.M.createArrayNode())) {
      ObjectNode input = recipe(); input.set("geometry", wrong); rejected(input, "geometry");
      input = recipe(); ((ArrayNode) input.at("/geometry/manualControlPoints")).set(0, wrong); rejected(input, AT);
    }
    for (String key : List.of("targets", "manualControlPoints")) {
      ObjectNode input = recipe(); ((ObjectNode) input.get("geometry")).remove(key); rejected(input, "geometry." + key);
      for (JsonNode wrong : List.of(NullNode.instance, Json.obj(), BooleanNode.FALSE, IntNode.valueOf(0), TextNode.valueOf("[]"))) {
        input = recipe(); ((ObjectNode) input.get("geometry")).set(key, wrong); rejected(input, "geometry." + key);
      }
    }
    ObjectNode input = recipe(); ((ObjectNode) input.get("geometry")).put("futureGeometry", true);
    rejected(input, "geometry.futureGeometry");
    input = recipe(); input.set("geometry", Json.obj()); rejected(input, "geometry.targets");
  }

  @Test
  void nonEmptyTargetsRemainExplicitlyUnsupported() {
    for (JsonNode target : List.of(Json.obj().put("faceId", "future"), NullNode.instance, BooleanNode.TRUE)) {
      ObjectNode input = recipe(); ((ObjectNode) input.get("geometry")).putArray("targets").add(target);
      ApiException e = assertThrows(ApiException.class, () -> normalize(input));
      assertEquals(400, e.status); assertEquals("UNSUPPORTED_FEATURE", e.code);
      assertTrue(e.getMessage().contains("geometry.targets"));
    }
  }

  @Test
  void sixteenPointsKeepArrayOrderIdsAndNoOpsAndNeverShareMutableInput() {
    ObjectNode input = recipe(); ArrayNode points = ((ObjectNode) input.get("geometry")).putArray("manualControlPoints");
    for (int i = 0; i < 16; i++) points.add(point(i == 0 ? "😀".repeat(100) : "warp-" + i)
        .put("enabled", i % 2 == 0).put("strength", i % 3 == 0 ? 0 : .5));
    ((ObjectNode) points.get(2)).put("dx", 0).put("dy", 0);
    ObjectNode before = input.deepCopy(), out = normalize(input);
    assertEquals(16, out.at("/geometry/manualControlPoints").size());
    assertTrue(before.get("geometry").equals((a, b) -> a.isNumber() && b.isNumber()
        ? Double.compare(a.doubleValue(), b.doubleValue()) : a.equals(b) ? 0 : 1, out.get("geometry")));
    assertEquals(before, input);
    assertEquals(out, normalize(out));
    points.add(point("seventeenth").put("enabled", false).put("strength", 0));
    rejected(input, "geometry.manualControlPoints");
    points.remove(16); ((ObjectNode) points.get(15)).put("id", points.get(1).get("id").asText());
    rejected(input, "geometry.manualControlPoints[15].id");
    first(input).put("x", .75);
    assertEquals(.5, out.at("/geometry/manualControlPoints/0/x").asDouble());
  }

  @Test
  void vectorLengthUsesBothAxesRadiusAndAbsoluteCapWithOnlySpecifiedTolerance() {
    for (boolean enabled : List.of(true, false)) for (double strength : new double[] {0, .5, 1}) {
      ObjectNode input = recipe(); first(input).put("enabled", enabled).put("strength", strength);
      first(input).put("dx", .06).put("dy", -.08).put("radius", .2); normalize(input);
      first(input).put("dx", .1000000000005).put("dy", 0); normalize(input);
      first(input).put("dx", .100000000002); rejected(input, AT);
      first(input).put("dx", .08).put("dy", .08); rejected(input, AT);
      first(input).put("dx", -.09).put("dy", .12).put("radius", .5); normalize(input);
      first(input).put("dx", .15).put("dy", .000001); rejected(input, AT);
      first(input).put("dx", .0100000000005).put("dy", 0).put("radius", .02); normalize(input);
      first(input).put("dx", .010000000002); rejected(input, AT);
      first(input).put("dx", .1500000000005).put("radius", .5); rejected(input, AT + ".dx");
    }
  }

  @Test
  void oldDefaultCanonicalBytesHashesAndRenderKeysRemainUnchanged() throws Exception {
    String minimal = new String(Objects.requireNonNull(getClass().getResourceAsStream("/r5/legacy-minimal-canonical.json")).readAllBytes(), StandardCharsets.UTF_8).strip();
    String full = new String(Objects.requireNonNull(getClass().getResourceAsStream("/r5/legacy-full-canonical.json")).readAllBytes(), StandardCharsets.UTF_8).strip();
    assertEquals("f4b2df2ae97032238a0a7cc18dc0856eb2bd3901b74da769fc2339b065c57bec", Json.hash(minimal));
    assertEquals("0a64b79f898ad40b6f401fc871ded14f5a64014249252809c57da72dffa32066", Json.hash(full));
    assertEquals(minimal, Json.canonical(normalize(Json.obj().put("schemaVersion", 2))));
    ObjectNode input = (ObjectNode) Json.read(minimal);
    for (boolean omitted : List.of(false, true)) {
      if (omitted) input.remove("geometry");
      String actual = Json.canonical(normalize(input));
      assertEquals(full, actual);
      assertEquals(Json.hash(full + "|800|8bit-srgb-cpu-m1"), Json.hash(actual + "|800|8bit-srgb-cpu-m1"));
    }
  }

  @Test
  void mixedR3R4LayersBackgroundAndFramingKeepTheirValuesAndGeometryOrderAffectsHash() {
    ObjectNode input = R4RecipeTest.recipe();
    input.set("geometry", recipe().get("geometry"));
    ((ArrayNode) input.get("localAdjustments")).insert(0, R3RecipeTest.brushLayer("local-color"));
    ((ObjectNode) input.get("framing")).put("rotateQuarterTurns", 1).put("flipX", true);
    ObjectNode out = normalize(input), withoutGeometry = input.deepCopy(); withoutGeometry.remove("geometry");
    ObjectNode old = normalize(withoutGeometry);
    for (String key : List.of("localAdjustments", "background", "framing", "detail", "decode", "colorNodes"))
      assertEquals(old.get(key), out.get(key), key);
    ArrayNode points = (ArrayNode) out.at("/geometry/manualControlPoints");
    points.add(point("second").put("dx", -.03));
    String orderedHash = Json.hash(Json.canonical(normalize(out)));
    JsonNode first = points.remove(0); points.add(first);
    assertNotEquals(orderedHash, Json.hash(Json.canonical(normalize(out))));
    assertEquals("photo", out.at("/source/photoId").asText());
    assertEquals(6, out.at("/source/orientation").asInt());
  }
}

package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;

class R3RecipeTest {
  private final Recipe recipes = new Recipe();

  static ObjectNode brushLayer(String id) {
    ObjectNode layer = (ObjectNode) Json.read("""
        {"id":"brush","kind":"LOCAL_COLOR","version":1,"enabled":true,
         "params":{"exposureEv":0,"temperatureOffset":0,"tint":0,"contrast":0,"highlights":0,"shadows":0,"saturation":0},
         "mask":{"kind":"BRUSH","version":1,"inverted":false,"strokes":[
           {"mode":"ADD","radius":0.05,"hardness":0.5,"opacity":1,"points":[[0.25,0.5],[0.6,0.5]]},
           {"mode":"ERASE","radius":0.02,"hardness":1,"opacity":0.5,"points":[[0.4,0.5]]}]}}
        """);
    return layer.put("id", id);
  }

  static ObjectNode recipe() {
    ObjectNode recipe = new Recipe().defaults("photo", "source-hash", 6);
    ((ArrayNode) recipe.get("localAdjustments")).add(brushLayer("brush"));
    recipe.set("background", Json.obj().put("mode", "SOLID").put("foregroundMaskId", "brush")
        .putNull("backgroundBlobId").put("color", "#aBc123"));
    return recipe;
  }

  static ObjectNode budgetLayer(String id, int strokes, int pointsPerStroke) {
    ObjectNode layer = brushLayer(id).put("enabled", false);
    ArrayNode target = ((ObjectNode) layer.get("mask")).putArray("strokes");
    for (int i = 0; i < strokes; i++) {
      ObjectNode stroke = Json.obj().put("mode", "ADD").put("radius", .002)
          .put("hardness", 0).put("opacity", 0);
      ArrayNode points = stroke.putArray("points");
      for (int j = 0; j < pointsPerStroke; j++) points.add(Json.M.createArrayNode().add(0).add(1));
      target.add(stroke);
    }
    return layer;
  }

  static void replace(ObjectNode recipe, String pointer, JsonNode value) {
    int split = pointer.lastIndexOf('/');
    JsonNode parent = recipe.at(pointer.substring(0, split));
    String key = pointer.substring(split + 1);
    if (parent.isArray()) ((ArrayNode) parent).set(Integer.parseInt(key), value);
    else ((ObjectNode) parent).set(key, value);
  }

  private ObjectNode normalize(JsonNode recipe) {
    return recipes.normalize(recipe, "photo", "source-hash", 6);
  }

  private void rejected(ObjectNode recipe, String location) {
    ApiException error = assertThrows(ApiException.class, () -> normalize(recipe));
    assertEquals(400, error.status);
    assertTrue(Set.of("INVALID_REQUEST", "UNSUPPORTED_FEATURE").contains(error.code));
    assertTrue(error.getMessage().contains(location), error.getMessage());
  }

  @Test
  void roundTripPreservesStrokeOrderSourceCoordinatesAndNormalizesOnlyColorCase() {
    ObjectNode input = recipe();
    ((ObjectNode) input.get("framing")).put("rotateQuarterTurns", 3).put("flipX", true).put("flipY", true);
    ObjectNode untouched = input.deepCopy();
    ObjectNode normalized = normalize(input);
    assertEquals(untouched, input, "Normalization must not mutate caller input");
    assertEquals("#ABC123", normalized.at("/background/color").asText());
    assertEquals("ADD", normalized.at("/localAdjustments/0/mask/strokes/0/mode").asText());
    assertEquals("ERASE", normalized.at("/localAdjustments/0/mask/strokes/1/mode").asText());
    assertEquals(.25, normalized.at("/localAdjustments/0/mask/strokes/0/points/0/0").asDouble());
    ObjectNode legacy = recipes.defaults("photo", "source-hash", 6);
    legacy.set("framing", input.get("framing"));
    assertEquals(normalize(legacy).get("framing"), normalized.get("framing"));
    assertEquals(normalized, normalize(normalized));
    ObjectNode upper = input.deepCopy();
    ((ObjectNode) upper.get("background")).put("color", "#ABC123");
    assertEquals(Json.hash(Json.canonical(normalized)), Json.hash(Json.canonical(normalize(upper))));
  }

  @ParameterizedTest
  @CsvSource({"LOCAL_EXPOSURE,RADIAL", "LOCAL_EXPOSURE,LINEAR", "LOCAL_EXPOSURE,BRUSH",
      "LOCAL_COLOR,RADIAL", "LOCAL_COLOR,LINEAR", "LOCAL_COLOR,BRUSH"})
  void bothLayerKindsAcceptAllManualMaskKinds(String layerKind, String maskKind) {
    ObjectNode input = recipe(), layer = (ObjectNode) input.at("/localAdjustments/0");
    layer.put("kind", layerKind).put("enabled", false);
    if (layerKind.equals("LOCAL_EXPOSURE")) {
      layer.remove("params");
      layer.put("exposureEv", -5);
    }
    if (!maskKind.equals("BRUSH")) layer.set("mask", Json.obj().put("kind", maskKind)
        .put("x1", .25).put("y1", .25).put("x2", .75).put("y2", .75).put("feather", .5).put("inverted", true));
    ObjectNode out = normalize(input);
    assertEquals(layerKind, out.at("/localAdjustments/0/kind").asText());
    assertEquals(maskKind, out.at("/localAdjustments/0/mask/kind").asText());
    assertEquals("brush", out.at("/background/foregroundMaskId").asText(), "Disabled color layers remain usable by background");
  }

  @Test
  void emptyBrushSingleDotsRepeatedPointsAndEraseOnlyAreValid() {
    ObjectNode input = recipe();
    ObjectNode mask = (ObjectNode) input.at("/localAdjustments/0/mask");
    mask.put("inverted", true).putArray("strokes");
    assertTrue(normalize(input).at("/localAdjustments/0/mask/strokes").isEmpty());
    ObjectNode repeated = budgetLayer("brush", 1, 256);
    ((ObjectNode) repeated.at("/mask/strokes/0")).put("mode", "ERASE");
    ((ArrayNode) input.get("localAdjustments")).set(0, repeated);
    assertEquals(256, normalize(input).at("/localAdjustments/0/mask/strokes/0/points").size());
  }

  static Stream<Arguments> malformedRecipes() {
    List<Arguments> cases = new ArrayList<>();
    String layer = "/localAdjustments/0", mask = layer + "/mask", stroke = mask + "/strokes/0";
    Map<String, List<String>> shapes = new LinkedHashMap<>();
    shapes.put(layer, List.of("id", "kind", "version", "enabled", "params", "mask"));
    shapes.put(layer + "/params", List.of("exposureEv", "temperatureOffset", "tint", "contrast", "highlights", "shadows", "saturation"));
    shapes.put(mask, List.of("kind", "version", "inverted", "strokes"));
    shapes.put(stroke, List.of("mode", "radius", "hardness", "opacity", "points"));
    shapes.put("/background", List.of("mode", "foregroundMaskId", "backgroundBlobId", "color"));
    for (var shape : shapes.entrySet()) {
      String pointer = shape.getKey(), location = location(pointer);
      for (String field : shape.getValue()) {
        ObjectNode input = recipe();
        ((ObjectNode) input.at(pointer)).remove(field);
        cases.add(Arguments.of("missing " + pointer + "/" + field, input, location + "." + field));
        if (!field.equals("backgroundBlobId")) {
          input = recipe();
          ((ObjectNode) input.at(pointer)).putNull(field);
          cases.add(Arguments.of("null " + pointer + "/" + field, input, location + "." + field));
        }
      }
      ObjectNode input = recipe();
      ((ObjectNode) input.at(pointer)).put("unexpected", 1);
      cases.add(Arguments.of("unknown " + pointer, input, location + ".unexpected"));
      for (String json : List.of("null", "[]", "1", "true", "\"text\"")) {
        input = recipe();
        replace(input, pointer, Json.read(json));
        cases.add(Arguments.of("object shape " + pointer + " " + json, input, location));
      }
    }
    Map<String, List<String>> invalid = new LinkedHashMap<>();
    invalid.put(layer + "/kind", List.of("\"BASIC_COLOR\"", "1", "true"));
    invalid.put(layer + "/id", List.of("\"\"", "\" \\t\\n\"", "\"　\"", "\" \"", "1", "false"));
    invalid.put(layer + "/enabled", List.of("0", "1", "\"true\""));
    invalid.put(layer + "/version", List.of("0", "2", "1.0", "true", "\"1\"", "4294967297"));
    invalid.put(mask + "/version", List.of("0", "2", "1.0", "true", "\"1\"", "4294967297"));
    invalid.put(mask + "/kind", List.of("\"brush\"", "\"SKY\"", "true"));
    invalid.put(mask + "/inverted", List.of("0", "1", "\"false\""));
    invalid.put(mask + "/strokes", List.of("{}", "false", "\"\""));
    invalid.put(stroke + "/mode", List.of("\"add\"", "\"REPLACE\"", "false"));
    invalid.put(stroke + "/radius", List.of("0.001999", "0.500001", "true", "\"0.05\"", "1e309"));
    invalid.put(stroke + "/hardness", List.of("-0.0001", "1.0001", "true", "\"0.5\""));
    invalid.put(stroke + "/opacity", List.of("-0.0001", "1.0001", "false", "\"1\""));
    invalid.put(stroke + "/points", List.of("[]", "{}", "false"));
    invalid.put(stroke + "/points/0", List.of("[]", "[0]", "[0,0,0]", "{}", "true", "null"));
    invalid.put(stroke + "/points/0/0", List.of("-0.0001", "1.0001", "true", "\"0\"", "null", "1e309"));
    invalid.put(stroke + "/points/0/1", List.of("-0.0001", "1.0001", "false", "\"1\"", "null"));
    invalid.put("/background/mode", List.of("\"AI\"", "\"solid\"", "true"));
    invalid.put("/background/foregroundMaskId", List.of("\"missing\"", "\"\"", "false", "1"));
    invalid.put("/background/backgroundBlobId", List.of("\"blob\"", "0", "false", "{}"));
    invalid.put("/background/color", List.of("\"#fff\"", "\"aabbcc\"", "\"#aabbccdd\"", "\"#gg0000\"", "\" #112233\"", "\"#112233\\n\"", "123456", "true"));
    for (String key : shapes.get(layer + "/params")) {
      String max = key.equals("exposureEv") ? "5.0001" : "1.0001";
      invalid.put(layer + "/params/" + key, List.of("-" + max, max, "true", "\"0\"", "1e309"));
    }
    invalid.put("/localAdjustments", List.of("null", "{}", "true"));
    for (var entry : invalid.entrySet()) for (String json : entry.getValue()) {
      ObjectNode input = recipe();
      ((ObjectNode) input.at(layer)).put("enabled", false);
      replace(input, entry.getKey(), Json.read(json));
      cases.add(Arguments.of(entry.getKey() + "=" + json, input, location(entry.getKey())));
    }
    return cases.stream();
  }

  static String location(String pointer) {
    return pointer.substring(1).replaceAll("/([0-9]+)(?=/|$)", "[$1]").replace('/', '.');
  }

  @ParameterizedTest(name = "{0}")
  @MethodSource("malformedRecipes")
  void strictContractRejectsMalformedValuesWithExactLocations(String name, ObjectNode input, String location) {
    rejected(input, location);
  }

  @Test
  void allNumericEndpointsAndFullUnicodeIdLimitAreAccepted() {
    for (int sign : new int[] {-1, 1}) {
      ObjectNode input = recipe();
      ObjectNode params = (ObjectNode) input.at("/localAdjustments/0/params");
      params.fieldNames().forEachRemaining(key -> params.put(key, sign * (key.equals("exposureEv") ? 5 : 1)));
      ObjectNode stroke = (ObjectNode) input.at("/localAdjustments/0/mask/strokes/0");
      stroke.put("radius", sign < 0 ? .002 : .5).put("hardness", sign < 0 ? 0 : 1).put("opacity", sign < 0 ? 0 : 1);
      stroke.set("points", Json.read("[[0,0],[1,1]]"));
      assertNotNull(normalize(input));
    }
    ObjectNode input = recipe();
    String id = "😀".repeat(100);
    ((ObjectNode) input.at("/localAdjustments/0")).put("id", id);
    ((ObjectNode) input.get("background")).put("foregroundMaskId", id);
    assertEquals(id, normalize(input).at("/localAdjustments/0/id").asText());
    ((ObjectNode) input.at("/localAdjustments/0")).put("id", id + "x");
    rejected(input, "localAdjustments[0].id");
  }

  @Test
  void independentStrokeMaskRecipeAndLayerBudgetsAreInclusiveAndNeverTruncated() {
    ObjectNode input = recipe();
    ArrayNode layers = (ArrayNode) input.get("localAdjustments");
    layers.set(0, budgetLayer("brush", 64, 1));
    assertEquals(64, normalize(input).at("/localAdjustments/0/mask/strokes").size());
    layers.set(0, budgetLayer("brush", 65, 1));
    rejected(input, "localAdjustments[0].mask.strokes");
    layers.set(0, budgetLayer("brush", 1, 257));
    rejected(input, "localAdjustments[0].mask.strokes[0].points");
    layers.set(0, budgetLayer("brush", 8, 256));
    assertEquals(8, normalize(input).at("/localAdjustments/0/mask/strokes").size());
    ((ArrayNode) layers.get(0).at("/mask/strokes")).add(budgetLayer("extra", 1, 1).at("/mask/strokes/0"));
    rejected(input, "localAdjustments[0].mask.strokes[8].points");
    layers.set(0, budgetLayer("brush", 8, 256));
    for (int i = 1; i < 4; i++) layers.add(budgetLayer("brush" + i, 8, 256));
    assertEquals(4, normalize(input).get("localAdjustments").size(), "8192 points accepted including disabled layers");
    layers.add(budgetLayer("overflow", 1, 1));
    rejected(input, "localAdjustments[4].mask.strokes");
    layers.removeAll();
    layers.add(budgetLayer("brush", 4, 256));
    for (int i = 1; i < 8; i++) layers.add(budgetLayer("brush" + i, 4, 256));
    assertEquals(8, normalize(input).get("localAdjustments").size());
    layers.add(budgetLayer("ninth", 0, 0));
    rejected(input, "localAdjustments");
  }

  @Test
  void budgetCannotBeBypassedWithExposureDisabledZeroOpacityOrInversion() {
    ObjectNode input = recipe();
    ArrayNode layers = (ArrayNode) input.get("localAdjustments");
    layers.removeAll();
    for (int i = 0; i < 5; i++) {
      ObjectNode layer = budgetLayer(i == 0 ? "brush" : "brush" + i, i == 4 ? 1 : 8, i == 4 ? 1 : 256);
      layer.put("kind", "LOCAL_EXPOSURE").put("exposureEv", 0).remove("params");
      ((ObjectNode) layer.get("mask")).put("inverted", true);
      layers.add(layer);
    }
    rejected(input, "localAdjustments[4].mask.strokes");
  }

  @Test
  void duplicateIdsAndFieldsFromOtherUnionBranchesAreRejected() {
    ObjectNode input = recipe();
    ((ArrayNode) input.get("localAdjustments")).add(brushLayer("brush"));
    rejected(input, "localAdjustments[1].id");
    input = recipe();
    ((ObjectNode) input.at("/localAdjustments/0")).put("exposureEv", 0);
    rejected(input, "localAdjustments[0].exposureEv");
    ((ObjectNode) input.at("/localAdjustments/0")).put("kind", "LOCAL_EXPOSURE");
    rejected(input, "localAdjustments[0].params");
    input = recipe();
    ((ObjectNode) input.at("/localAdjustments/0/mask")).put("feather", .5);
    rejected(input, "localAdjustments[0].mask.feather");
  }

  @Test
  void backgroundModesRequireExactFieldsAndCurrentLocalReference() {
    for (String mode : List.of("KEEP", "TRANSPARENT")) {
      ObjectNode input = recipe(), background = (ObjectNode) input.get("background");
      background.put("mode", mode).remove("color");
      if (mode.equals("KEEP")) background.putNull("foregroundMaskId");
      assertEquals(mode, normalize(input).at("/background/mode").asText());
      background.put("color", "#123456");
      rejected(input, "background.color");
    }
    ObjectNode input = recipe();
    ObjectNode background = (ObjectNode) input.get("background");
    background.put("mode", "KEEP").remove("color");
    rejected(input, "background.foregroundMaskId");
    input = recipe();
    ((ArrayNode) input.get("localAdjustments")).removeAll();
    rejected(input, "background.foregroundMaskId");
    input = recipe();
    ((ObjectNode) input.get("background")).put("foregroundMaskId", "color-1");
    rejected(input, "background.foregroundMaskId");
    input = recipe();
    input.remove("background");
    assertEquals(recipes.defaults("photo", "source-hash", 6).get("background"), normalize(input).get("background"));
  }


  @Test
  void legacyExposureCanonicalSnapshotIsUnchanged() {
    ObjectNode input = recipes.defaults("photo", "source-hash", 6);
    ((ArrayNode) input.get("localAdjustments")).add(Json.read("""
        {"id":"legacy","kind":"LOCAL_EXPOSURE","version":1,"enabled":true,"exposureEv":0.5,
         "mask":{"kind":"RADIAL","x1":0.25,"y1":0.25,"x2":0.75,"y2":0.75,"feather":0.5,"inverted":false}}
        """));
    JsonNode previousCanonical = Json.read("""
        {"schemaVersion":2,"pipelineVersion":"dual-v2",
         "source":{"photoId":"photo","originalSha256":"source-hash","orientation":6},
         "decode":{"profileId":"raw-linear-srgb-v1","decoderVersion":"cpu-m1"},
         "colorNodes":[{"id":"color-1","kind":"BASIC_COLOR","version":1,"enabled":true,
          "params":{"exposureEv":0.0,"temperatureOffset":0.0,"tint":0.0,"contrast":0.0,"highlights":0.0,"shadows":0.0,"saturation":0.0}}],
         "geometry":{"targets":[],"manualControlPoints":[]},
         "localAdjustments":[{"id":"legacy","kind":"LOCAL_EXPOSURE","version":1,"enabled":true,"exposureEv":0.5,
          "mask":{"kind":"RADIAL","x1":0.25,"y1":0.25,"x2":0.75,"y2":0.75,"feather":0.5,"inverted":false}}],
         "background":{"mode":"KEEP","foregroundMaskId":null,"backgroundBlobId":null},
         "detail":{"denoise":0,"clarity":0,"superResolution":{"enabled":false,"scale":2,"modelId":null}},
         "framing":{"crop":{"x":0.0,"y":0.0,"width":1.0,"height":1.0},"rotateQuarterTurns":0,"flipX":false,"flipY":false},
         "overlays":[],"modelManifest":[]}
        """);
    assertEquals(Json.canonical(previousCanonical), Json.canonical(normalize(input)));
    assertEquals(Json.hash(Json.canonical(previousCanonical)), Json.hash(Json.canonical(normalize(input))));
  }

  @Test
  void nonFiniteNumbersAndOverflowingSchemaVersionAreRejected() {
    for (double value : new double[] {Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY}) {
      ObjectNode input = recipe();
      ((ObjectNode) input.at("/localAdjustments/0/params")).put("exposureEv", value);
      rejected(input, "localAdjustments[0].params.exposureEv");
    }
    ObjectNode input = recipe().put("schemaVersion", 4294967298L);
    assertThrows(ApiException.class, () -> normalize(input));
  }
}

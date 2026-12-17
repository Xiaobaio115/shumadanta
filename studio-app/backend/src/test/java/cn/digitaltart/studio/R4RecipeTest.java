package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class R4RecipeTest {
  final Recipe recipes = new Recipe();

  static ObjectNode layer(String id) {
    ObjectNode layer = R3RecipeTest.brushLayer(id).put("kind", "LOCAL_RETOUCH");
    layer.set("params", Json.obj().put("amount", .35).put("radius", .006).put("detailProtection", .65));
    return layer;
  }

  static ObjectNode recipe() {
    ObjectNode recipe = new Recipe().defaults("photo", "hash", 1);
    recipe.putArray("localAdjustments").add(layer("retouch"));
    recipe.set("background", Json.obj().put("mode", "SOLID").put("foregroundMaskId", "retouch")
        .putNull("backgroundBlobId").put("color", "#ABC123"));
    return recipe;
  }

  static ObjectNode budgetLayer(String id, int strokes, int points) {
    ObjectNode layer = R3RecipeTest.budgetLayer(id, strokes, points).put("kind", "LOCAL_RETOUCH");
    layer.set("params", Json.obj().put("amount", 0).put("radius", .001).put("detailProtection", 1));
    return layer;
  }

  ObjectNode normalize(JsonNode input) { return recipes.normalize(input, "photo", "hash", 1); }

  void rejected(ObjectNode input, String location) {
    ApiException e = assertThrows(ApiException.class, () -> normalize(input), location);
    assertEquals(400, e.status);
    assertTrue(e.getMessage().contains(location), e.getMessage());
  }

  @ParameterizedTest
  @ValueSource(strings = {"BRUSH", "RADIAL", "LINEAR"})
  void manualMasksBoundsAndDisabledBackgroundReferencesRoundTrip(String kind) {
    ObjectNode input = recipe(), layer = (ObjectNode) input.at("/localAdjustments/0");
    if (!kind.equals("BRUSH")) layer.set("mask", Json.obj().put("kind", kind)
        .put("x1", .1).put("y1", .2).put("x2", .8).put("y2", .9).put("feather", .5).put("inverted", true));
    for (boolean enabled : List.of(true, false)) for (boolean upper : List.of(true, false)) {
      layer.put("enabled", enabled);
      layer.set("params", Json.obj().put("amount", upper ? 1.0 : 0.0)
          .put("radius", upper ? .03 : .001).put("detailProtection", upper ? 1.0 : 0.0));
      ObjectNode before = input.deepCopy(), out = normalize(input);
      assertEquals(before, input);
      // Existing numeric normalization uses doubles, including legacy color/framing values.
      assertTrue(input.equals((a, b) -> a.isNumber() && b.isNumber()
          ? Double.compare(a.doubleValue(), b.doubleValue()) : a.equals(b) ? 0 : 1, out));
      assertEquals(out, normalize(out));
      assertEquals("retouch", out.at("/background/foregroundMaskId").asText());
    }
  }

  @ParameterizedTest
  @ValueSource(strings = {"amount", "radius", "detailProtection"})
  void parametersRejectMissingNonNumbersNonFiniteAndOutOfRangeEvenWhenDisabled(String key) {
    double min = key.equals("radius") ? .001 : 0, max = key.equals("radius") ? .03 : 1;
    for (JsonNode invalid : List.of(BooleanNode.TRUE, NullNode.instance, TextNode.valueOf("0.5"),
        Json.obj(), Json.M.createArrayNode(), DoubleNode.valueOf(min - .000001),
        DoubleNode.valueOf(max + .000001), DoubleNode.valueOf(Double.NaN),
        DoubleNode.valueOf(Double.POSITIVE_INFINITY))) {
      ObjectNode input = recipe();
      ((ObjectNode) input.at("/localAdjustments/0")).put("enabled", false);
      ((ObjectNode) input.at("/localAdjustments/0/params")).put("amount", 0).set(key, invalid);
      rejected(input, "localAdjustments[0].params." + key);
    }
    ObjectNode input = recipe();
    ((ObjectNode) input.at("/localAdjustments/0/params")).remove(key);
    rejected(input, "localAdjustments[0].params." + key);
  }

  @Test
  void exactLayerAndParameterFieldsVersionAndIdsRemainStrictAcrossKinds() {
    for (String key : List.of("id", "kind", "version", "enabled", "params", "mask")) {
      ObjectNode input = recipe();
      ((ObjectNode) input.at("/localAdjustments/0")).remove(key);
      rejected(input, "localAdjustments[0]." + key);
    }
    for (JsonNode version : List.of(IntNode.valueOf(2), DoubleNode.valueOf(1),
        LongNode.valueOf(4294967297L), TextNode.valueOf("1"), BooleanNode.TRUE, NullNode.instance)) {
      ObjectNode input = recipe();
      ((ObjectNode) input.at("/localAdjustments/0")).set("version", version);
      rejected(input, "localAdjustments[0].version");
    }
    ObjectNode input = recipe();
    ((ObjectNode) input.at("/localAdjustments/0")).put("exposureEv", 0);
    rejected(input, "localAdjustments[0].exposureEv");
    input = recipe();
    ((ObjectNode) input.at("/localAdjustments/0/params")).put("automatic", true);
    rejected(input, "localAdjustments[0].params.automatic");
    input = recipe();
    ((ObjectNode) input.at("/localAdjustments/0")).put("enabled", "false");
    rejected(input, "localAdjustments[0].enabled");
    for (String id : List.of("", " \u3000", "x".repeat(101))) {
      input = recipe();
      ((ObjectNode) input.at("/localAdjustments/0")).put("id", id);
      rejected(input, "localAdjustments[0].id");
    }
    input = recipe();
    ((ArrayNode) input.get("localAdjustments")).add(R3RecipeTest.brushLayer("retouch"));
    rejected(input, "localAdjustments[1].id");
  }

  @Test
  void zeroAmountDisabledLayersStillValidateMasksAndSharedBudgets() {
    ObjectNode input = recipe();
    ArrayNode layers = input.putArray("localAdjustments");
    for (int i = 0; i < 8; i++) layers.add(budgetLayer(i == 0 ? "retouch" : "layer-" + i, 4, 256));
    assertEquals(8, normalize(input).get("localAdjustments").size()); // Exactly 8192 points.
    layers.add(layer("ninth"));
    rejected(input, "localAdjustments");
    layers.remove(8);
    layers.set(7, budgetLayer("layer-7", 5, 256));
    rejected(input, "localAdjustments[7].mask.strokes");
    for (ObjectNode bad : List.of(budgetLayer("retouch", 65, 1), budgetLayer("retouch", 1, 257),
        budgetLayer("retouch", 9, 256))) {
      input = recipe();
      input.putArray("localAdjustments").add(bad);
      rejected(input, "localAdjustments[0].mask.strokes");
    }
    input = recipe();
    input.putArray("localAdjustments").add(budgetLayer("retouch", 64, 32));
    assertEquals(64, normalize(input).at("/localAdjustments/0/mask/strokes").size()); // 2048 per mask.
    ObjectNode bad = (ObjectNode) input.at("/localAdjustments/0/mask/strokes/0");
    ((ArrayNode) bad.get("points")).set(0, Json.M.createArrayNode().add(true).add(.5));
    rejected(input, "localAdjustments[0].mask.strokes[0].points[0][0]");
    input = recipe();
    ((ObjectNode) input.at("/localAdjustments/0")).put("enabled", false);
    ((ObjectNode) input.at("/localAdjustments/0/params")).put("amount", 0);
    ((ObjectNode) input.at("/localAdjustments/0/mask")).putArray("strokes");
    assertTrue(normalize(input).at("/localAdjustments/0/mask/strokes").isEmpty());
  }

  @Test
  void oldDefaultsAndLayerOrderRemainCompatibleAndDanglingReferencesAreRejected() {
    ObjectNode defaults = recipes.defaults("photo", "hash", 1);
    assertEquals(defaults, normalize(Json.obj().put("schemaVersion", 2)));
    ObjectNode legacy = defaults.deepCopy();
    ObjectNode color = R3RecipeTest.brushLayer("color");
    ObjectNode exposure = color.deepCopy().put("id", "exposure").put("kind", "LOCAL_EXPOSURE").put("exposureEv", .5);
    exposure.remove("params");
    legacy.putArray("localAdjustments").add(color).add(exposure);
    ObjectNode normalizedLegacy = normalize(legacy);
    ObjectNode mixed = legacy.deepCopy();
    ((ArrayNode) mixed.get("localAdjustments")).insert(1, layer("retouch"));
    ObjectNode normalizedMixed = normalize(mixed);
    assertEquals(normalizedLegacy.at("/localAdjustments/0"), normalizedMixed.at("/localAdjustments/0"));
    assertEquals(normalizedLegacy.at("/localAdjustments/1"), normalizedMixed.at("/localAdjustments/2"));
    assertEquals("LOCAL_RETOUCH", normalizedMixed.at("/localAdjustments/1/kind").asText());
    assertEquals(Json.canonical(normalizedMixed), Json.canonical(normalize(normalizedMixed)));
    ObjectNode dangling = recipe();
    dangling.putArray("localAdjustments");
    rejected(dangling, "background.foregroundMaskId");
  }
}

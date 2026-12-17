package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import org.junit.jupiter.api.Test;

class R10RecipeTest {
  static final String RANGE = "/localAdjustments/0/params/skinRange";
  static ObjectNode range() {
    return Json.obj().put("version", 1).put("enabled", true).put("sampleX", .3).put("sampleY", .62)
        .put("tolerance", .08).put("softness", .5);
  }
  static ObjectNode layer() {
    ObjectNode layer = R4RecipeTest.layer("skin");
    layer.set("mask", Json.read("{\"kind\":\"RADIAL\",\"x1\":0.1,\"y1\":0.2,\"x2\":0.8,\"y2\":0.9,\"feather\":0.5,\"inverted\":false}"));
    ((ObjectNode) layer.get("params")).set("skinRange", range());
    return layer;
  }
  static ObjectNode recipe() {
    ObjectNode r = new Recipe().defaults("photo", "hash", 1);
    r.putArray("localAdjustments").add(layer()); return r;
  }
  static ObjectNode normalize(JsonNode r) { return new Recipe().normalize(r, "photo", "hash", 1); }
  static ObjectNode config(ObjectNode r) { return (ObjectNode) r.at(RANGE); }
  static void rejected(ObjectNode r, String field) {
    ApiException e = assertThrows(ApiException.class, () -> normalize(r), Json.str(r));
    assertEquals(400, e.status); assertEquals("INVALID_REQUEST", e.code);
    assertTrue(e.getMessage().contains("localAdjustments[0]." + field), e.getMessage());
  }

  @Test void acceptsInclusiveBoundsPreservesDisabledConfigAndIndependentSampleCoordinates() {
    for (boolean upper : List.of(false, true)) {
      ObjectNode r = recipe(); ((ObjectNode) r.at("/localAdjustments/0")).put("enabled", false);
      ((ObjectNode) r.at("/localAdjustments/0/params")).put("amount", 0);
      config(r).put("enabled", false).put("sampleX", upper ? 1 : 0).put("sampleY", upper ? 0 : 1)
          .put("tolerance", upper ? .3 : .01).put("softness", upper ? 1 : .05);
      ObjectNode before = r.deepCopy(), normalized = normalize(r);
      assertEquals(before, r); assertEquals(normalized, normalize(normalized));
      assertEquals(config(r).get("enabled"), config(normalized).get("enabled"));
      for (String field : List.of("sampleX", "sampleY", "tolerance", "softness"))
        assertEquals(config(r).get(field).doubleValue(), config(normalized).get(field).doubleValue(), field);
      ((ObjectNode) r.at("/localAdjustments/0/mask")).put("x1", .05).put("x2", .95).put("inverted", true);
      assertEquals(config(normalized), config(normalize(r)));
      assertTrue(Recipe.requiresSkinRange(normalized));
    }
  }

  @Test void rejectsIncompleteOrUnknownRangeAndWrongShapeEvenWhenOff() {
    for (JsonNode value : List.of(NullNode.instance, BooleanNode.FALSE, TextNode.valueOf("disabled"), IntNode.valueOf(0), Json.M.createArrayNode())) {
      ObjectNode r = recipe(); ((ObjectNode) r.at("/localAdjustments/0/params")).set("skinRange", value);
      rejected(r, "params.skinRange");
    }
    for (String field : List.of("version", "enabled", "sampleX", "sampleY", "tolerance", "softness", "unknown")) {
      ObjectNode r = recipe(); config(r).put("enabled", false);
      if (field.equals("unknown")) config(r).put(field, 0); else config(r).remove(field);
      rejected(r, "params.skinRange." + field);
    }
  }

  @Test void rejectsCoercedNonFiniteAndOutOfRangeNumbersWithoutClamping() {
    for (String field : List.of("sampleX", "sampleY", "tolerance", "softness")) {
      double min = field.equals("tolerance") ? .01 : field.equals("softness") ? .05 : 0;
      double max = field.equals("tolerance") ? .3 : 1;
      for (JsonNode bad : List.of(BooleanNode.TRUE, TextNode.valueOf("0.1"), NullNode.instance, Json.obj(), Json.M.createArrayNode(),
          DoubleNode.valueOf(Math.nextDown(min)), DoubleNode.valueOf(Math.nextUp(max)),
          DoubleNode.valueOf(Double.NaN), DoubleNode.valueOf(Double.POSITIVE_INFINITY), DoubleNode.valueOf(Double.NEGATIVE_INFINITY))) {
        ObjectNode r = recipe(); config(r).put("enabled", false).set(field, bad);
        ((ObjectNode) r.at("/localAdjustments/0")).put("enabled", false);
        ((ObjectNode) r.at("/localAdjustments/0/params")).put("amount", 0);
        rejected(r, "params.skinRange." + field);
      }
    }
  }

  @Test void versionAndEnabledHaveExactTypes() {
    for (String raw : List.of("0", "2", "1.0", "1e0", "4294967297", "\"1\"", "true", "null")) {
      ObjectNode r = recipe(); config(r).set("version", Json.read(raw)); rejected(r, "params.skinRange.version");
    }
    for (String raw : List.of("0", "1", "\"false\"", "null", "{}", "[]")) {
      ObjectNode r = recipe(); config(r).set("enabled", Json.read(raw)); rejected(r, "params.skinRange.enabled");
    }
  }

  @Test void optionalExtensionDoesNotWeakenLegacyParamsOrLeakToOtherKinds() {
    for (boolean present : List.of(false, true)) for (String key : List.of("amount", "radius", "detailProtection", "unknown")) {
      ObjectNode r = recipe(), params = (ObjectNode) r.at("/localAdjustments/0/params");
      if (!present) params.remove("skinRange");
      if (key.equals("unknown")) params.put(key, true); else params.remove(key);
      rejected(r, "params." + key);
    }
    for (String key : List.of("amount", "radius", "detailProtection")) {
      ObjectNode r = recipe(); ((ObjectNode) r.at("/localAdjustments/0/params")).put(key, true);
      rejected(r, "params." + key);
    }
    for (String kind : List.of("LOCAL_COLOR", "LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL", "LOCAL_EXPOSURE")) {
      ObjectNode r = recipe(), layer = R9RecipeTest.layer(kind);
      if (kind.equals("LOCAL_EXPOSURE")) layer.set("skinRange", range());
      else ((ObjectNode) layer.get("params")).set("skinRange", range());
      r.putArray("localAdjustments").add(layer);
      rejected(r, kind.equals("LOCAL_EXPOSURE") ? "skinRange" : "params.skinRange");
    }
  }

  @Test void absentRangeKeepsExactLegacyLayerBytesAndRemovingRangeRestoresThem() {
    // Literal legacy normalized output, independent of the new extension's implementation.
    String expected = "{\"id\":\"skin\",\"kind\":\"LOCAL_RETOUCH\",\"version\":1,\"enabled\":true,\"params\":{\"amount\":0.35,\"radius\":0.006,\"detailProtection\":0.65},\"mask\":{\"kind\":\"RADIAL\",\"x1\":0.1,\"y1\":0.2,\"x2\":0.8,\"y2\":0.9,\"feather\":0.5,\"inverted\":false}}";
    ObjectNode legacy = recipe(); ((ObjectNode) legacy.at("/localAdjustments/0/params")).remove("skinRange");
    ObjectNode old = normalize(legacy); assertEquals(expected, Json.str(old.at("/localAdjustments/0")));
    assertFalse(Recipe.requiresSkinRange(old));
    ObjectNode withRange = normalize(recipe()); assertNotEquals(Json.canonical(old), Json.canonical(withRange));
    ((ObjectNode) withRange.at("/localAdjustments/0/params")).remove("skinRange");
    assertEquals(Json.canonical(old), Json.canonical(normalize(withRange)));
    assertEquals(Json.hash(Json.canonical(old)), Json.hash(Json.canonical(normalize(withRange))));
  }

  @Test void capabilitiesScanAllLayersAndDoNotDependOnProtectionOrRetouchStrength() {
    ObjectNode r = recipe(), skin = layer().put("enabled", false);
    ((ObjectNode) skin.get("params")).put("amount", 0); ((ObjectNode) skin.at("/params/skinRange")).put("enabled", false);
    r.putArray("localAdjustments").add(R9RecipeTest.layer("LOCAL_COLOR")).add(skin);
    assertTrue(Recipe.requiresSkinRange(normalize(r))); assertTrue(Recipe.requiresFaceProtection(normalize(r)));
    ((ArrayNode) r.get("localAdjustments")).remove(1);
    assertFalse(Recipe.requiresSkinRange(normalize(r))); assertTrue(Recipe.requiresFaceProtection(normalize(r)));
  }
}

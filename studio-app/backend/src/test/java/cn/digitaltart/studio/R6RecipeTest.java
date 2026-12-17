package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

class R6RecipeTest {
  final Recipe recipes = new Recipe();

  static ObjectNode layer(String kind) {
    ObjectNode layer = R3RecipeTest.brushLayer(kind.toLowerCase(Locale.ROOT)).put("kind", kind);
    layer.set("params", switch (kind) {
      case "LOCAL_TINT" -> Json.obj().put("color", "#aBc123").put("amount", .5).put("preserveLuminance", true);
      case "LOCAL_BLUR" -> Json.obj().put("amount", .5).put("radius", .006);
      case "LOCAL_HEAL" -> Json.obj().put("amount", .5).put("sourceOffsetX", -.1).put("sourceOffsetY", .2);
      default -> throw new IllegalArgumentException(kind);
    });
    return layer;
  }

  @Test
  void repairMethodIsExplicitAndLegacyCanonicalRecipeIsPreserved() {
    ObjectNode input = localRecipe("LOCAL_HEAL");
    ObjectNode legacy = normalize(input);
    assertFalse(legacy.at("/localAdjustments/0/params").has("method"));
    ObjectNode params = (ObjectNode) first(input).get("params");
    params.put("method", "TEXTURE_V1");
    ObjectNode textured = normalize(input);
    assertEquals("TEXTURE_V1", textured.at("/localAdjustments/0/params/method").asText());
    assertEquals(textured, normalize(textured));
    assertNotEquals(Json.hash(Json.canonical(legacy)), Json.hash(Json.canonical(textured)));
    first(input).put("enabled", false); params.put("amount", 0);
    for (JsonNode bad : List.of(NullNode.instance, BooleanNode.TRUE, IntNode.valueOf(1),
        TextNode.valueOf("CLONE"), TextNode.valueOf("TEXTURE_V3"), Json.obj(), Json.M.createArrayNode())) {
      params.set("method", bad); rejected(input, ".method");
    }
    params.remove("method"); first(input).put("enabled", true); params.put("amount", .5);
    assertEquals(legacy, normalize(input));
  }

  @ParameterizedTest
  @ValueSource(strings = {"TEXTURE_V1", "BOUNDARY_V1", "TEXTURE_V2", "BOUNDARY_V2"})
  void repairMethodsStayExplicitEvenAtZeroOrDisabled(String method) {
    ObjectNode input = localRecipe("LOCAL_HEAL");
    ObjectNode params = (ObjectNode) first(input).get("params");
    params.put("method", method).put("amount", 0); first(input).put("enabled", false);
    ObjectNode normalized = normalize(input);
    assertEquals(method, normalized.at("/localAdjustments/0/params/method").asText());
    assertEquals(normalized, normalize(normalized));
    params.put("method", "BOUNDARY_V3"); rejected(input, ".method");
  }

  @Test
  void repairAlgorithmVersionsHaveDistinctStableRecipeIdentities() {
    ObjectNode input = localRecipe("LOCAL_HEAL");
    ObjectNode params = (ObjectNode) first(input).get("params");
    Set<String> hashes = new HashSet<>();
    ObjectNode legacy = normalize(input);
    hashes.add(Json.hash(Json.canonical(legacy)));
    for (String method : List.of("TEXTURE_V1", "BOUNDARY_V1", "TEXTURE_V2", "BOUNDARY_V2")) {
      params.put("method", method);
      ObjectNode normalized = normalize(input);
      assertEquals(method, normalized.at("/localAdjustments/0/params/method").asText());
      assertEquals(normalized, normalize(normalized));
      assertTrue(hashes.add(Json.hash(Json.canonical(normalized))), method);
    }
    params.remove("method");
    assertEquals(legacy, normalize(input));
    assertEquals(5, hashes.size());
  }

  static ObjectNode overlay(String kind, String id) {
    ObjectNode item = Json.obj().put("id", id).put("kind", kind).put("version", 1)
        .put("enabled", true).put("x", .5).put("y", .5).put("size", .4)
        .put("rotation", 0).put("opacity", 1).put("color", "#abC123");
    if (kind.equals("TEXT")) item.put("text", " 数码蛋挞😀\n第二行 ").put("font", "SYSTEM_SANS");
    else item.put("shape", "STAR");
    return item;
  }

  static ObjectNode recipe() {
    ObjectNode r = new Recipe().defaults("photo", "hash", 1);
    r.putArray("localAdjustments").add(layer("LOCAL_TINT")).add(layer("LOCAL_BLUR")).add(layer("LOCAL_HEAL"));
    ((ObjectNode) r.get("detail")).put("denoise", .25).put("clarity", .5);
    r.putArray("overlays").add(overlay("TEXT", "text")).add(overlay("STICKER", "sticker"));
    return r;
  }

  ObjectNode normalize(JsonNode input) { return recipes.normalize(input, "photo", "hash", 1); }
  static ObjectNode first(ObjectNode r) { return (ObjectNode) r.at("/localAdjustments/0"); }
  static ObjectNode firstOverlay(ObjectNode r) { return (ObjectNode) r.at("/overlays/0"); }
  static ObjectNode localRecipe(String kind) {
    ObjectNode r = recipe(); r.putArray("localAdjustments").add(layer(kind)); return r;
  }
  static ObjectNode overlayRecipe(String kind) {
    ObjectNode r = recipe(); r.putArray("overlays").add(overlay(kind, "overlay")); return r;
  }
  void rejected(ObjectNode input, String at) {
    ApiException e = assertThrows(ApiException.class, () -> normalize(input), at);
    assertEquals(400, e.status); assertTrue(e.getMessage().contains(at), e.getMessage());
  }
  static List<JsonNode> nonNumbers() {
    return List.of(BooleanNode.TRUE, BooleanNode.FALSE, NullNode.instance, TextNode.valueOf("0.5"),
        Json.obj(), Json.M.createArrayNode(), DoubleNode.valueOf(Double.NaN),
        DoubleNode.valueOf(Double.POSITIVE_INFINITY), DoubleNode.valueOf(Double.NEGATIVE_INFINITY));
  }

  @ParameterizedTest
  @ValueSource(strings = {"LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"})
  void threeMasksDisabledZeroAndBackgroundReferencesRemainNormalized(String kind) {
    for (String maskKind : List.of("BRUSH", "RADIAL", "LINEAR")) for (boolean enabled : List.of(false, true)) {
      ObjectNode input = localRecipe(kind), layer = first(input);
      layer.put("enabled", enabled); ((ObjectNode) layer.get("params")).put("amount", enabled ? 1 : 0);
      if (!maskKind.equals("BRUSH")) layer.set("mask", Json.obj().put("kind", maskKind)
          .put("x1", .1).put("y1", .2).put("x2", .8).put("y2", .9).put("feather", .5).put("inverted", false));
      input.set("background", Json.obj().put("mode", "SOLID").put("foregroundMaskId", layer.get("id").asText())
          .putNull("backgroundBlobId").put("color", "#ABC123"));
      ObjectNode before = input.deepCopy(), output = normalize(input);
      assertEquals(before, input); assertEquals(output, normalize(output));
      assertEquals(kind, output.at("/localAdjustments/0/kind").asText());
      assertEquals(maskKind, output.at("/localAdjustments/0/mask/kind").asText());
      assertEquals(enabled, output.at("/localAdjustments/0/enabled").asBoolean());
      if (kind.equals("LOCAL_TINT")) assertEquals("#ABC123", output.at("/localAdjustments/0/params/color").asText());
      ((ObjectNode) layer.get("params")).put("amount", .25);
      assertEquals(enabled ? 1 : 0, output.at("/localAdjustments/0/params/amount").asDouble());
    }
  }

  @ParameterizedTest
  @CsvSource({"LOCAL_TINT,amount,0,1", "LOCAL_BLUR,amount,0,1", "LOCAL_BLUR,radius,.001,.03",
      "LOCAL_HEAL,amount,0,1", "LOCAL_HEAL,sourceOffsetX,-1,1", "LOCAL_HEAL,sourceOffsetY,-1,1"})
  void localNumbersRejectBoolMissingNonfiniteAndRangeEvenDisabled(String kind, String key, double min, double max) {
    ObjectNode input = localRecipe(kind); first(input).put("enabled", false);
    ObjectNode params = (ObjectNode) first(input).get("params"); params.put("amount", 0);
    for (JsonNode bad : nonNumbers()) { params.set(key, bad); rejected(input, "localAdjustments[0].params." + key); }
    for (double bad : new double[] {min - 1e-8, max + 1e-8}) {
      params.put(key, bad); rejected(input, "localAdjustments[0].params." + key);
    }
    for (double good : new double[] {min, max}) { params.put(key, good); normalize(input); }
    params.remove(key); rejected(input, "localAdjustments[0].params." + key);
  }

  @ParameterizedTest
  @ValueSource(strings = {"LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"})
  void localStrictFieldsTypesIdsAndMaskBudgetAreSharedWithLegacy(String kind) {
    for (String field : List.of("id", "kind", "version", "enabled", "params", "mask")) {
      ObjectNode input = localRecipe(kind); first(input).remove(field); rejected(input, "localAdjustments[0]." + field);
    }
    for (String target : List.of("", "/params", "/mask")) {
      ObjectNode input = localRecipe(kind); ((ObjectNode) input.at("/localAdjustments/0" + target)).put("extra", true);
      rejected(input, "localAdjustments[0]");
    }
    for (JsonNode value : List.of(BooleanNode.TRUE, TextNode.valueOf("1"), DoubleNode.valueOf(1), LongNode.valueOf(4294967297L), NullNode.instance)) {
      ObjectNode input = localRecipe(kind); first(input).set("version", value); rejected(input, ".version");
    }
    for (JsonNode value : List.of(IntNode.valueOf(1), TextNode.valueOf("false"), NullNode.instance)) {
      ObjectNode input = localRecipe(kind); first(input).set("enabled", value); rejected(input, ".enabled");
    }
    for (String id : List.of("", "\u00a0\u0085\u3000", "😀".repeat(101))) {
      ObjectNode input = localRecipe(kind); first(input).put("id", id); rejected(input, ".id");
    }
    ObjectNode input = localRecipe(kind); first(input).put("id", "😀".repeat(100)); normalize(input);
    ArrayNode budgetLayers = input.putArray("localAdjustments");
    for (int i = 0; i < 4; i++) {
      ObjectNode budget = R3RecipeTest.budgetLayer("budget-" + i, 8, 256).put("kind", kind);
      budget.set("params", layer(kind).get("params")); budgetLayers.add(budget);
    }
    normalize(input);
    ((ArrayNode) input.get("localAdjustments")).add(layer(kind)); rejected(input, "8192");
    ArrayNode layers = input.putArray("localAdjustments");
    for (int i = 0; i < 8; i++) layers.add(layer(kind).put("id", "layer-" + i)); normalize(input);
    layers.add(layer(kind)); rejected(input, "localAdjustments"); layers.remove(8);
    ((ObjectNode) layers.get(7)).put("id", "layer-0"); rejected(input, ".id");
  }

  @Test
  void tintColorAndPreserveLuminanceCannotBeCoercedOrSkippedAtZero() {
    ObjectNode input = localRecipe("LOCAL_TINT"); first(input).put("enabled", false);
    ObjectNode params = (ObjectNode) first(input).get("params"); params.put("amount", 0);
    for (JsonNode bad : List.of(TextNode.valueOf("#fff"), TextNode.valueOf("#12345678"), TextNode.valueOf("red"),
        TextNode.valueOf("#abcdef\n"), BooleanNode.TRUE, IntNode.valueOf(123456), NullNode.instance)) {
      params.set("color", bad); rejected(input, ".color");
    }
    params.put("color", "#000000"); normalize(input);
    for (JsonNode bad : List.of(TextNode.valueOf("true"), IntNode.valueOf(1), NullNode.instance)) {
      params.set("preserveLuminance", bad); rejected(input, ".preserveLuminance");
    }
    params.remove("preserveLuminance"); rejected(input, ".preserveLuminance");
  }

  @ParameterizedTest
  @ValueSource(strings = {"denoise", "clarity"})
  void detailAcceptsBoundsAndRejectsUnknownNonfiniteBooleanAndRange(String key) {
    ObjectNode input = recipe(), detail = (ObjectNode) input.get("detail");
    for (JsonNode bad : nonNumbers()) { detail.set(key, bad); rejected(input, "detail." + key); }
    for (double bad : new double[] {-.00001, 1.00001}) { detail.put(key, bad); rejected(input, "detail." + key); }
    for (double good : new double[] {0, .6, 1}) { detail.put(key, good); assertEquals(good, normalize(input).at("/detail/" + key).asDouble()); }
    detail.put("extra", true); rejected(input, "detail.extra");
  }

  @Test
  void partialDetailAndSuperResolutionDefaultsKeepLegacyCanonicalHash() {
    ObjectNode input = recipes.defaults("photo", "hash", 1);
    String canonical = Json.canonical(normalize(input));
    for (String partial : List.of("{}", "{\"denoise\":0.0}", "{\"clarity\":-0.0}",
        "{\"superResolution\":{}}", "{\"superResolution\":{\"scale\":2.0}}",
        "{\"superResolution\":{\"enabled\":false,\"modelId\":null}}")) {
      input.set("detail", Json.read(partial)); assertEquals(canonical, Json.canonical(normalize(input)), partial);
    }
    input.remove("detail"); assertEquals(canonical, Json.canonical(normalize(input)));
    input.set("detail", Json.obj().put("clarity", .4));
    assertEquals(0, normalize(input).at("/detail/denoise").asInt());
    assertEquals(.4, normalize(input).at("/detail/clarity").asDouble());
  }

  @Test
  void superResolutionRemainsDefaultOnlyWithoutCoercion() {
    for (String detail : List.of("null", "[]", "false", "{\"superResolution\":null}",
        "{\"superResolution\":[]}", "{\"superResolution\":{\"enabled\":true}}",
        "{\"superResolution\":{\"enabled\":0}}", "{\"superResolution\":{\"enabled\":null}}",
        "{\"superResolution\":{\"scale\":true}}", "{\"superResolution\":{\"scale\":\"2\"}}",
        "{\"superResolution\":{\"scale\":4}}", "{\"superResolution\":{\"modelId\":\"ai\"}}",
        "{\"superResolution\":{\"extra\":0}}")) {
      ObjectNode input = recipe(); input.set("detail", Json.read(detail)); rejected(input, "detail");
    }
  }

  @ParameterizedTest
  @CsvSource({"x,0,1", "y,0,1", "size,.05,1", "rotation,-180,180", "opacity,0,1"})
  void overlayNumbersRequireFiniteValuesWithinBoundsEvenDisabled(String key, double min, double max) {
    for (String kind : List.of("TEXT", "STICKER")) {
      ObjectNode input = overlayRecipe(kind), item = firstOverlay(input); item.put("enabled", false).put("opacity", 0);
      for (JsonNode bad : nonNumbers()) { item.set(key, bad); rejected(input, "overlays[0]." + key); }
      for (double bad : new double[] {min - 1e-8, max + 1e-8}) { item.put(key, bad); rejected(input, "overlays[0]." + key); }
      for (double good : new double[] {min, max}) { item.put(key, good); normalize(input); }
    }
  }

  @ParameterizedTest
  @ValueSource(strings = {"TEXT", "STICKER"})
  void overlayRequiresAllAndOnlyOwnFieldsAndStrictTypes(String kind) {
    ObjectNode template = overlay(kind, "id");
    List<String> fields = new ArrayList<>(); template.fieldNames().forEachRemaining(fields::add);
    for (String field : fields) {
      ObjectNode input = overlayRecipe(kind); firstOverlay(input).remove(field); rejected(input, "overlays[0]." + field);
    }
    for (String field : List.of("url", "path", "fontPath", kind.equals("TEXT") ? "shape" : "text")) {
      ObjectNode input = overlayRecipe(kind); firstOverlay(input).put(field, "forbidden"); rejected(input, "overlays[0]." + field);
    }
    for (JsonNode bad : List.of(BooleanNode.TRUE, NullNode.instance, TextNode.valueOf("1"), DoubleNode.valueOf(1), IntNode.valueOf(2))) {
      ObjectNode input = overlayRecipe(kind); firstOverlay(input).set("version", bad); rejected(input, ".version");
    }
    for (JsonNode bad : List.of(IntNode.valueOf(0), TextNode.valueOf("false"), NullNode.instance)) {
      ObjectNode input = overlayRecipe(kind); firstOverlay(input).set("enabled", bad); rejected(input, ".enabled");
    }
    for (JsonNode bad : List.of(TextNode.valueOf("#fff"), TextNode.valueOf("#abcdef\n"), TextNode.valueOf("#12345678"),
        IntNode.valueOf(0), NullNode.instance)) {
      ObjectNode input = overlayRecipe(kind); firstOverlay(input).put("enabled", false).put("opacity", 0).set("color", bad); rejected(input, ".color");
    }
    ObjectNode input = overlayRecipe(kind); firstOverlay(input).put("kind", "IMAGE"); rejected(input, ".kind");
  }

  @Test
  void textUnicodeLengthsWhitespaceLfCountAndFontEnumAreExact() {
    ObjectNode input = overlayRecipe("TEXT"), item = firstOverlay(input);
    item.put("enabled", false).put("opacity", 0);
    for (String good : List.of("😀".repeat(80), "汉".repeat(80), " a \n b \n c ", "a\r\nb\r\nc", "a\rb\rc\rd", "a\u2028b\u2028c\u2028d")) {
      item.put("text", good); assertEquals(good, normalize(input).at("/overlays/0/text").asText());
    }
    for (JsonNode bad : List.of(TextNode.valueOf("😀".repeat(81)), TextNode.valueOf("a\nb\nc\n"),
        TextNode.valueOf("a\nb\nc\nd"), TextNode.valueOf(""), TextNode.valueOf("\u00a0\u0085\u3000\n"),
        BooleanNode.TRUE, NullNode.instance, IntNode.valueOf(2))) {
      item.set("text", bad); rejected(input, ".text");
    }
    item.put("text", "ok");
    for (JsonNode bad : List.of(TextNode.valueOf("Arial"), TextNode.valueOf("SYSTEM_SERIF"), TextNode.valueOf("C:/font.ttf"), NullNode.instance)) {
      item.set("font", bad); rejected(input, ".font");
    }
  }

  @Test
  void allStickerShapesAreSupportedOnlyAsEnums() {
    ObjectNode input = overlayRecipe("STICKER"), item = firstOverlay(input);
    for (String shape : List.of("STAR", "HEART", "CIRCLE", "RING")) { item.put("shape", shape); normalize(input); }
    for (JsonNode bad : List.of(TextNode.valueOf("star"), TextNode.valueOf("RECT"), TextNode.valueOf("https://example.com"), NullNode.instance, IntNode.valueOf(1))) {
      item.put("enabled", false).put("opacity", 0).set("shape", bad); rejected(input, ".shape");
    }
  }

  @Test
  void overlayBudgetUnicodeIdsOrderingAndIndependentCopiesArePreserved() {
    ObjectNode input = recipe(); ArrayNode overlays = input.putArray("overlays");
    for (int i = 0; i < 16; i++) overlays.add(overlay(i % 2 == 0 ? "TEXT" : "STICKER", "overlay-" + i).put("enabled", i % 3 == 0));
    firstOverlay(input).put("id", "😀".repeat(100));
    ObjectNode before = input.deepCopy(), output = normalize(input);
    assertEquals(before, input); assertEquals(16, output.get("overlays").size()); assertEquals(output, normalize(output));
    assertEquals("#ABC123", output.at("/overlays/0/color").asText());
    for (int i = 0; i < 16; i++) assertEquals(overlays.get(i).get("id"), output.get("overlays").get(i).get("id"));
    JsonNode first = overlays.remove(0); overlays.add(first);
    assertNotEquals(Json.hash(Json.canonical(output)), Json.hash(Json.canonical(normalize(input))));
    overlays.add(overlay("TEXT", "17").put("enabled", false)); rejected(input, "overlays"); overlays.remove(16);
    ((ObjectNode) overlays.get(15)).put("id", overlays.get(0).get("id").asText()); rejected(input, ".id");
    for (String bad : List.of("", "\u00a0\u0085\u3000", "😀".repeat(101))) {
      ((ObjectNode) overlays.get(15)).put("id", bad); rejected(input, ".id");
    }
    for (JsonNode bad : List.of(NullNode.instance, Json.obj(), BooleanNode.FALSE)) {
      input.set("overlays", bad); rejected(input, "overlays");
    }
    assertEquals("😀".repeat(100), output.at("/overlays/0/id").asText());
  }
}

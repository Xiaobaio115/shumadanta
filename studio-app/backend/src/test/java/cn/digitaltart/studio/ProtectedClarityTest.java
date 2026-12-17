package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;
import java.util.Set;
import org.junit.jupiter.api.Test;

class ProtectedClarityTest {
  static final String METHOD = "CLARITY_PROTECTED_V1";
  final Recipe recipes = new Recipe();
  ObjectNode base() { return recipes.defaults("photo", "hash", 1); }
  ObjectNode normalize(JsonNode recipe) { return recipes.normalize(recipe, "photo", "hash", 1); }
  ObjectNode versioned(double amount) {
    ObjectNode recipe = base();
    ((ObjectNode) recipe.get("detail")).put("clarity", amount).put("clarityMethod", METHOD);
    return recipe;
  }
  WorkerRegistry.Worker worker(Set<String> caps, String decoder, Instant seen) {
    return new WorkerRegistry.Worker(caps, Json.obj(), Json.M.createArrayNode().add(decoder), seen);
  }

  @Test void omittedMethodPreservesFixedLegacyCanonicalHashes() {
    for (double amount : new double[]{0, .75}) {
      ObjectNode input = base();
      if (amount > 0) ((ObjectNode) input.get("detail")).put("clarity", amount);
      ObjectNode normalized = normalize(input);
      assertFalse(normalized.path("detail").has("clarityMethod"));
      assertFalse(Recipe.requiresProtectedClarity(normalized));
      assertEquals(amount == 0
          ? "60ac27e23953c300bb103406736ee0fa7e87bae7e7e13d7944fb24a0efdbeec7"
          : "143dabd599c1046008f8f9cfa038951d8bfd674c9de5689d18569722819f64d3",
          Json.hash(Json.canonical(normalized)));
      assertEquals(Json.canonical(normalized), Json.canonical(normalize(normalized)));
    }
    ObjectNode partial = base(); partial.putObject("detail");
    assertEquals(Json.canonical(normalize(base())), Json.canonical(normalize(partial)));
    partial.remove("detail");
    assertEquals(Json.canonical(normalize(base())), Json.canonical(normalize(partial)));
  }

  @Test void explicitVersionIsPreservedAndOnlyPositiveClarityRequiresCapability() {
    for (double amount : new double[]{0, -0.0, .001, .75, 1}) {
      ObjectNode normalized = normalize(versioned(amount));
      assertEquals(METHOD, normalized.at("/detail/clarityMethod").asText());
      assertEquals(amount > 0, Recipe.requiresProtectedClarity(normalized));
      assertEquals(normalized, normalize(normalized));
      ObjectNode legacy = normalized.deepCopy(); ((ObjectNode) legacy.get("detail")).remove("clarityMethod");
      assertNotEquals(Json.hash(Json.canonical(legacy)), Json.hash(Json.canonical(normalized)));
      if (amount == 0) assertTrue(normalized.at("/detail/clarity").isIntegralNumber());
    }
    ObjectNode missingAmount = versioned(0); ((ObjectNode) missingAmount.get("detail")).remove("clarity");
    assertFalse(Recipe.requiresProtectedClarity(normalize(missingAmount)));
    assertEquals(METHOD, normalize(missingAmount).at("/detail/clarityMethod").asText());
  }

  @Test void rejectsEveryOtherExplicitMethodEvenAtZero() {
    for (double amount : new double[]{0, .5}) for (String value : new String[]{
        "null", "true", "0", "[]", "{}", "\"\"", "\"CLARITY_PROTECTED_V2\"",
        "\"clarity_protected_v1\"", "\"CLARITY_PROTECTED_V1 \""}) {
      ObjectNode recipe = versioned(amount);
      ((ObjectNode) recipe.get("detail")).set("clarityMethod", Json.read(value));
      ApiException error = assertThrows(ApiException.class, () -> normalize(recipe), value);
      assertTrue(error.getMessage().contains("detail.clarityMethod"));
    }
    for (String value : new String[]{"null", "true", "\"0.5\"", "[]", "{}", "-0.01", "1.01", "1e999"}) {
      ObjectNode recipe = versioned(0);
      ((ObjectNode) recipe.get("detail")).set("clarity", Json.read(value.replace("-.01", "-0.01")));
      assertThrows(ApiException.class, () -> normalize(recipe), value);
    }
  }

  @Test void liveSameWorkerMustSupportTaskDecoderAndAllRecipeFeatures() {
    WorkerRegistry registry = new WorkerRegistry();
    var legacy = worker(Set.of("PREVIEW", "EXPORT"), "PNG", Instant.now());
    registry.workers.put("legacy", legacy);
    for (String type : new String[]{"PREVIEW", "EXPORT"}) {
      assertDoesNotThrow(() -> registry.requireRender(type, "PNG", versioned(0)));
      assertTrue(registry.acceptsRender(legacy, type, "PNG", versioned(0)));
      assertEquals("CLARITY_PROTECTED_UNAVAILABLE",
          assertThrows(ApiException.class, () -> registry.requireRender(type, "PNG", versioned(.5))).code);
      assertFalse(registry.acceptsRender(legacy, type, "PNG", versioned(.5)));
    }
    var capable = worker(Set.of("PREVIEW", "EXPORT", METHOD), "PNG", Instant.now());
    registry.workers.put("capable", capable);
    assertTrue(registry.supports(METHOD, "PNG"));
    assertFalse(registry.supports(METHOD, "RAW"));
    assertDoesNotThrow(() -> registry.requireRender("EXPORT", "PNG", versioned(.5)));
    assertFalse(registry.acceptsRender(capable, "EXPORT", "RAW", versioned(.5)));
    assertFalse(registry.acceptsRender(worker(Set.of("PREVIEW", METHOD), "PNG", Instant.now()),
        "EXPORT", "PNG", versioned(.5)));
    ObjectNode both = versioned(.5);
    ((ObjectNode) both.get("detail")).set("colorDenoise", Json.obj().put("method", "CHROMA_LOCAL_V1").put("amount", .5));
    registry.workers.put("color", worker(Set.of("PREVIEW", "EXPORT", "COLOR_DENOISE_V1"), "PNG", Instant.now()));
    assertThrows(ApiException.class, () -> registry.requireRender("PREVIEW", "PNG", both));
    registry.workers.put("both", worker(Set.of("PREVIEW", "EXPORT", METHOD, "COLOR_DENOISE_V1"), "PNG", Instant.now()));
    assertDoesNotThrow(() -> registry.requireRender("PREVIEW", "PNG", both));
    registry.workers.clear();
    registry.workers.put("expired", worker(capable.capabilities(), "PNG", Instant.now().minusSeconds(40)));
    assertFalse(registry.supports(METHOD, null));
    assertThrows(ApiException.class, () -> registry.requireRender("PREVIEW", "PNG", versioned(.5)));
  }

  @Test void capabilityReadinessRejectsPartialWorkersAndEmptyDecoders() {
    WorkerRegistry registry = new WorkerRegistry();
    for (Set<String> caps : Set.of(Set.of(METHOD), Set.of("PREVIEW", METHOD), Set.of("EXPORT", METHOD))) {
      registry.workers.put(caps.toString(), worker(caps, "PNG", Instant.now()));
      assertFalse(registry.supports(METHOD, null));
    }
    registry.workers.put("empty", new WorkerRegistry.Worker(Set.of("PREVIEW", "EXPORT", METHOD),
        Json.obj(), Json.M.createArrayNode(), Instant.now()));
    assertFalse(registry.supports(METHOD, null));
  }
}

package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import org.junit.jupiter.api.Test;

/** M3: model-produced subject/hair matte is a real mask kind, not geometry. */
class R14AlphaMaskTest {
  static final String MASK = "/localAdjustments/0/mask";

  static ObjectNode alpha(Object... classes) {
    ArrayNode names = Json.M.createArrayNode();
    for (Object name : classes) names.add((String) name);
    ObjectNode mask = Json.obj().put("kind", "ALPHA").put("version", 1)
        .put("inverted", false).put("feather", .01);
    mask.set("classes", names);
    return mask;
  }

  static ObjectNode recipe(ObjectNode mask) {
    ObjectNode r = new Recipe().defaults("photo", "hash", 1);
    ObjectNode layer = Json.obj().put("id", "subject-1").put("kind", "LOCAL_EXPOSURE")
        .put("version", 1).put("enabled", false).put("exposureEv", 0);
    layer.set("mask", mask);
    r.putArray("localAdjustments").add(layer);
    return r;
  }

  static ObjectNode normalize(JsonNode r) { return new Recipe().normalize(r, "photo", "hash", 1); }

  static void rejected(ObjectNode r, String pointer) {
    ApiException e = assertThrows(ApiException.class, () -> normalize(r));
    assertEquals(400, e.status);
    assertTrue(e.getMessage().contains(location(pointer)), e.getMessage());
  }

  static String location(String pointer) {
    return pointer.substring(1).replaceAll("/([0-9]+)", "[$1]").replace('/', '.');
  }

  @Test void normalizesEmptyClassesAsWholeSubject() {
    ObjectNode mask = (ObjectNode) normalize(recipe(alpha())).at(MASK);
    assertEquals("ALPHA", mask.path("kind").asText());
    assertEquals(1, mask.path("version").asInt());
    assertEquals(0, mask.path("classes").size());
    assertEquals(.01, mask.path("feather").asDouble(), 1e-12);
  }

  @Test void normalizesClassNamesUpperCasedAndDeduplicated() {
    ObjectNode mask = (ObjectNode) normalize(recipe(alpha("hair", "HAIR", "clothes"))).at(MASK);
    assertEquals(2, mask.path("classes").size());
    assertEquals("HAIR", mask.path("classes").get(0).asText());
    assertEquals("CLOTHES", mask.path("classes").get(1).asText());
  }

  @Test void rejectsUnknownClass() {
    rejected(recipe(alpha("SKY")), MASK + ".classes[0]");
  }

  @Test void rejectsFeatherAboveFivePercent() {
    ObjectNode r = recipe(alpha());
    ((ObjectNode) r.at(MASK)).put("feather", .2);
    rejected(r, MASK + ".feather");
  }

  @Test void rejectsMissingInverted() {
    ObjectNode r = recipe(alpha());
    ((ObjectNode) r.at(MASK)).remove("inverted");
    rejected(r, MASK + ".inverted");
  }

  @Test void rejectsExtraField() {
    ObjectNode r = recipe(alpha());
    ((ObjectNode) r.at(MASK)).put("points", Json.M.createArrayNode());
    rejected(r, MASK + ".points");
  }

  @Test void alphaMaskCanDriveBackgroundReplacement() {
    ObjectNode r = recipe(alpha());
    ObjectNode background = Json.obj().put("mode", "TRANSPARENT")
        .put("foregroundMaskId", "subject-1").putNull("backgroundBlobId");
    r.set("background", background);
    ObjectNode normalized = normalize(r);
    assertEquals("ALPHA", normalized.at(MASK).path("kind").asText());
    assertEquals("subject-1", normalized.at("/background/foregroundMaskId").asText());
  }

  @Test void alphaMaskDeclaresSubjectSegmentCapabilityContract() {
    assertTrue(Recipe.requiresSubjectSegment(recipe(alpha())));
    assertFalse(Recipe.requiresSubjectSegment(new Recipe().defaults("photo", "hash", 1)));
  }
}

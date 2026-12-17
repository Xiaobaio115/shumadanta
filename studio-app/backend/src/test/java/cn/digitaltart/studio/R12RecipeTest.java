package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.List;
import org.junit.jupiter.api.Test;

class R12RecipeTest {
  static final String MASK = "/localAdjustments/0/mask";

  static ObjectNode polygon() {
    ArrayNode points = Json.M.createArrayNode();
    points.add(Json.M.createArrayNode().add(.2).add(.2));
    points.add(Json.M.createArrayNode().add(.8).add(.2));
    points.add(Json.M.createArrayNode().add(.8).add(.8));
    points.add(Json.M.createArrayNode().add(.2).add(.8));
    ObjectNode mask = Json.obj().put("kind", "POLYGON").put("version", 1).put("inverted", false).put("feather", .02);
    mask.set("points", points);
    return mask;
  }

  static ObjectNode recipe() {
    ObjectNode r = new Recipe().defaults("photo", "hash", 1);
    ObjectNode layer = Json.obj().put("id", "lasso-1").put("kind", "LOCAL_EXPOSURE").put("version", 1)
        .put("enabled", true).put("exposureEv", .5);
    layer.set("mask", polygon());
    r.putArray("localAdjustments").add(layer);
    return r;
  }

  static ObjectNode normalize(JsonNode r) { return new Recipe().normalize(r, "photo", "hash", 1); }

  static void rejected(ObjectNode r, String pointer) {
    ApiException e = assertThrows(ApiException.class, () -> normalize(r));
    assertEquals(400, e.status);
    assertEquals("INVALID_REQUEST", e.code);
    assertTrue(e.getMessage().contains(location(pointer)), e.getMessage());
  }

  static String location(String pointer) {
    return pointer.substring(1).replaceAll("/([0-9]+)", "[$1]").replace('/', '.');
  }

  @Test void normalizesPolygonSelection() {
    ObjectNode mask = (ObjectNode) normalize(recipe()).at(MASK);
    assertEquals("POLYGON", mask.path("kind").asText());
    assertEquals(1, mask.path("version").asInt());
    assertEquals(false, mask.path("inverted").asBoolean());
    assertEquals(.02, mask.path("feather").asDouble(), 1e-12);
    assertEquals(4, mask.path("points").size());
    assertEquals(.8, mask.path("points").get(2).get(0).asDouble(), 1e-12);
  }

  @Test void rejectsTooFewOrTooManyVertices() {
    ObjectNode two = recipe();
    ArrayNode twoPoints = (ArrayNode) two.at(MASK).get("points");
    while (twoPoints.size() > 2) twoPoints.remove(twoPoints.size() - 1);
    rejected(two, MASK + ".points");

    ObjectNode many = recipe();
    ArrayNode manyPoints = (ArrayNode) many.at(MASK).get("points");
    for (int i = 0; i < 253; i++) manyPoints.add(Json.M.createArrayNode().add(.5).add(.5));
    rejected(many, MASK + ".points");
  }

  @Test void rejectsDegenerateArea() {
    ObjectNode r = recipe();
    ArrayNode points = (ArrayNode) r.at(MASK).get("points");
    points.removeAll();
    points.add(Json.M.createArrayNode().add(.2).add(.2));
    points.add(Json.M.createArrayNode().add(.4).add(.4));
    points.add(Json.M.createArrayNode().add(.6).add(.6));
    rejected(r, MASK + ".points");
  }

  @Test void rejectsOutOfRangeOrBooleanCoordinates() {
    ObjectNode high = recipe();
    ((ArrayNode) high.at(MASK).get("points").get(0)).set(0, Json.M.getNodeFactory().numberNode(1.2));
    rejected(high, MASK + ".points[0][0]");

    ObjectNode bool = recipe();
    ((ArrayNode) bool.at(MASK).get("points").get(1)).set(1, BooleanNode.TRUE);
    rejected(bool, MASK + ".points[1][1]");
  }

  @Test void rejectsFeatherOutsideContract() {
    ObjectNode r = recipe();
    ((ObjectNode) r.at(MASK)).put("feather", .06);
    rejected(r, MASK + ".feather");
    ((ObjectNode) r.at(MASK)).put("feather", -.01);
    rejected(r, MASK + ".feather");
  }

  @Test void rejectsUnknownOrMissingFields() {
    ObjectNode extra = recipe();
    ((ObjectNode) extra.at(MASK)).put("hardness", .5);
    assertThrows(ApiException.class, () -> normalize(extra));

    ObjectNode missing = recipe();
    ((ObjectNode) missing.at(MASK)).remove(List.of("version"));
    assertThrows(ApiException.class, () -> normalize(missing));
  }

  @Test void keepsExistingMaskKindsUnchanged() {
    ObjectNode r = recipe();
    ((ObjectNode) r.at(MASK)).removeAll();
    ((ObjectNode) r.at(MASK)).put("kind", "RADIAL").put("x1", .2).put("y1", .2).put("x2", .8).put("y2", .8)
        .put("feather", .5).put("inverted", false);
    ObjectNode mask = (ObjectNode) normalize(r).at(MASK);
    assertEquals("RADIAL", mask.path("kind").asText());
    assertFalse(mask.has("points"));
  }
}

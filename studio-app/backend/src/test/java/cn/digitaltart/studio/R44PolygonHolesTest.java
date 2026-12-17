package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static cn.digitaltart.studio.R15ObjectSelectionTest.points;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class R44PolygonHolesTest {
  static final String MASK = R12RecipeTest.MASK;

  static ObjectNode mask() {
    ObjectNode mask = Json.obj().put("kind", "POLYGON").put("version", 2)
        .put("inverted", false).put("feather", .02);
    mask.set("points", points(.1, .1, .9, .1, .9, .9, .1, .9));
    mask.putArray("holes").add(points(.3, .3, .5, .3, .5, .5, .3, .5));
    return mask;
  }

  static ObjectNode recipe(ObjectNode mask) {
    ObjectNode recipe = R12RecipeTest.recipe();
    ((ObjectNode) recipe.at("/localAdjustments/0")).set("mask", mask);
    return recipe;
  }

  static JsonNode normalized(ObjectNode mask) { return R12RecipeTest.normalize(recipe(mask)).at(MASK); }
  static ApiException rejected(ObjectNode mask) {
    ApiException error = assertThrows(ApiException.class, () -> normalized(mask));
    assertEquals(400, error.status);
    assertEquals("INVALID_REQUEST", error.code);
    assertTrue(error.getMessage().contains("localAdjustments[0].mask"), error.getMessage());
    return error;
  }

  static ArrayNode circle(int count, double x, double y, double radius) {
    ArrayNode ring = Json.M.createArrayNode();
    for (int i = 0; i < count; i++) {
      double angle = 2 * Math.PI * i / count;
      ring.addArray().add(x + Math.cos(angle) * radius).add(y + Math.sin(angle) * radius);
    }
    return ring;
  }

  static ArrayNode reverse(JsonNode ring) {
    ArrayNode reversed = Json.M.createArrayNode();
    for (int i = ring.size() - 1; i >= 0; i--) reversed.add(ring.get(i).deepCopy());
    return reversed;
  }

  @Test void normalizesAndPreservesHoleOrderWindingAndWholeMaskControls() {
    ObjectNode input = mask().put("inverted", true).put("feather", .05);
    input.set("points", reverse(input.get("points")));
    ((ArrayNode) input.get("holes")).add(points(.6, .6, .6, .8, .8, .8, .8, .6));
    JsonNode output = normalized(input);
    assertEquals(input, output);
    assertEquals(output, normalized((ObjectNode) output.deepCopy()));
    assertNotSame(input.get("holes"), output.get("holes"));
  }

  @Test void acceptsEmptyHolesCollinearSamplingConcaveOutlineAndSmallValidHole() {
    ObjectNode mask = mask();
    mask.set("points", points(.1, .1, .5, .1, .9, .1, .9, .9, .7, .6, .1, .9));
    mask.putArray("holes");
    assertEquals(0, normalized(mask).path("holes").size());
    mask.withArray("holes").add(points(.3, .3, .302, .3, .302, .302, .3, .302));
    assertEquals(1, normalized(mask).path("holes").size());
  }

  @Test void classifiesNearZeroEdgesByEuclideanLength() {
    double epsilon = PolygonGeometry.EPSILON;
    ObjectNode mask = mask();
    mask.putArray("holes");
    mask.set("points", points(0, 0, .6 * epsilon, .6 * epsilon, .8, 0, .8, .8, 0, .8));
    assertTrue(rejected(mask).getMessage().contains("重复相邻顶点"));
    mask.set("points", points(0, 0, epsilon, 0, .8, 0, .8, .8, 0, .8));
    assertTrue(rejected(mask).getMessage().contains("重复相邻顶点"));

    // Both components are below epsilon, but their Euclidean length is above it.
    // This edge is nonzero; the separate nonadjacent boundary-touch check still rejects the ring.
    mask.set("points", points(0, 0, .8 * epsilon, .8 * epsilon, .8, 0, .8, .8, 0, .8));
    assertTrue(rejected(mask).getMessage().contains("自交或自接触"));
  }

  @ParameterizedTest
  @ValueSource(doubles = {0, 1e-13})
  void rejectsSubEpsilonDotProductBacktracking(double perpendicularOffset) {
    double retreat = 1.5e-12;
    ObjectNode mask = mask();
    mask.putArray("holes");
    // The reversed edge exceeds epsilon in length, while -epsilon < dot < 0.
    // Both exact and near-collinear reversals must fail the adjacent-edge rule.
    mask.set("points", points(0, 0, .5, 0, .5 - retreat, perpendicularOffset, .5, .8, 0, .8));
    assertTrue(rejected(mask).getMessage().contains("折返重叠"));
  }

  @Test void normalizesIntegerCoordinatesWithoutChangingShape() {
    ObjectNode mask = mask();
    mask.set("points", Json.read("[[0,0],[1,0],[1,1],[0,1]]"));
    JsonNode result = normalized(mask);
    assertTrue(result.path("points").get(0).get(0).isDouble());
    assertEquals(0, result.path("points").get(0).get(0).doubleValue());
    assertEquals(mask.path("holes"), result.path("holes"));
  }

  @Test void v1RemainsStrictAndRetainsItsHistoricalGeometrySemantics() {
    ObjectNode old = R12RecipeTest.polygon();
    assertEquals(old, normalized(old));
    assertFalse(normalized(old).has("holes"));
    old.putArray("holes");
    rejected(old);
    old.remove("holes");
    // Non-zero-area crossing accepted by legacy shoelace validation remains valid in v1.
    old.set("points", points(.1, .1, .9, .8, .1, .9, .8, .1));
    assertDoesNotThrow(() -> normalized(old));
    old.put("version", 2).putArray("holes");
    rejected(old);
  }

  @ParameterizedTest
  @ValueSource(strings = {"missingHoles", "nullHoles", "nonArrayHoles", "extra", "wrongVersion", "floatVersion",
      "outside", "touchOuter", "crossConcaveOuter", "crossHoles", "touchHoles", "nested", "duplicateHole",
      "selfIntersect", "selfIntersectOuter", "backtracking", "duplicateVertex", "degenerate", "tinyHole",
      "shortHole", "longHole", "nonFinite", "infinite", "boolean", "outOfBounds", "nonPair", "tooManyHoles"})
  void rejectsMalformedOrUnsafeTopology(String invalidCase) {
    ObjectNode mask = mask();
    ArrayNode holes = (ArrayNode) mask.path("holes");
    switch (invalidCase) {
      case "missingHoles" -> mask.remove("holes");
      case "nullHoles" -> mask.putNull("holes");
      case "nonArrayHoles" -> mask.putObject("holes");
      case "extra" -> mask.put("offsetX", .1);
      case "wrongVersion" -> mask.put("version", 3);
      case "floatVersion" -> mask.put("version", 2.0);
      case "outside" -> holes.set(0, points(.01, .2, .09, .2, .09, .4, .01, .4));
      case "touchOuter" -> holes.set(0, points(.1, .2, .2, .2, .2, .4, .1, .4));
      case "crossConcaveOuter" -> {
        mask.set("points", points(.1, .1, .9, .1, .9, .9, .6, .9, .6, .4, .4, .4, .4, .9, .1, .9));
        holes.set(0, points(.2, .3, .8, .3, .8, .7, .2, .7));
      }
      case "crossHoles" -> holes.add(points(.4, .2, .6, .2, .6, .4, .4, .4));
      case "touchHoles" -> holes.add(points(.5, .3, .7, .3, .7, .5, .5, .5));
      case "nested" -> holes.add(points(.35, .35, .45, .35, .45, .45, .35, .45));
      case "duplicateHole" -> holes.add(holes.get(0).deepCopy());
      case "selfIntersect" -> holes.set(0, points(.2, .2, .6, .5, .2, .6, .5, .2));
      case "selfIntersectOuter" -> mask.set("points", points(.1, .1, .9, .8, .1, .9, .8, .1));
      case "backtracking" -> holes.set(0, points(.2, .2, .6, .2, .4, .2, .4, .6, .2, .6));
      case "duplicateVertex" -> holes.set(0, points(.2, .2, .4, .2, .4, .2, .4, .4, .2, .4));
      case "degenerate" -> holes.set(0, points(.2, .2, .4, .4, .6, .6));
      case "tinyHole" -> holes.set(0, points(.2, .2, .2001, .2, .2001, .2001, .2, .2001));
      case "shortHole" -> holes.set(0, points(.2, .2, .4, .2));
      case "longHole" -> holes.set(0, circle(257, .4, .4, .05));
      case "nonFinite" -> ((ArrayNode) holes.get(0).get(0)).set(0, DoubleNode.valueOf(Double.NaN));
      case "infinite" -> ((ArrayNode) holes.get(0).get(0)).set(0, DoubleNode.valueOf(Double.POSITIVE_INFINITY));
      case "boolean" -> ((ArrayNode) holes.get(0).get(0)).set(0, BooleanNode.TRUE);
      case "outOfBounds" -> ((ArrayNode) holes.get(0).get(0)).set(0, DoubleNode.valueOf(1.1));
      case "nonPair" -> ((ArrayNode) holes.get(0).get(0)).add(.5);
      case "tooManyHoles" -> { for (int i = 0; i < 16; i++) holes.add(holes.get(0).deepCopy()); }
      default -> fail(invalidCase);
    }
    rejected(mask);
  }

  @Test void acceptsSixteenDisjointHolesAndRejectsSeventeenth() {
    ObjectNode mask = mask();
    ArrayNode holes = mask.putArray("holes");
    for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++)
      holes.add(circle(4, .2 + x * .2, .2 + y * .2, .025));
    assertEquals(16, normalized(mask).path("holes").size());
    holes.add(circle(4, .5, .5, .025));
    rejected(mask);
  }

  static ObjectNode fullBudget() {
    ObjectNode mask = mask();
    mask.set("points", circle(256, .5, .5, .45));
    ArrayNode holes = mask.putArray("holes");
    holes.add(circle(256, .3, .4, .06));
    holes.add(circle(256, .7, .4, .06));
    holes.add(circle(256, .5, .7, .06));
    return mask;
  }

  @Test void countsOuterAndInnerVerticesTogetherIncludingAcrossRecipeLayers() {
    ObjectNode full = fullBudget();
    assertDoesNotThrow(() -> normalized(full));
    full.withArray("holes").add(circle(3, .5, .4, .02));
    assertTrue(rejected(full).getMessage().contains("1024"));
    ObjectNode recipe = recipe(fullBudget());
    ArrayNode layers = (ArrayNode) recipe.path("localAdjustments");
    for (int i = 1; i < 8; i++) layers.add(((ObjectNode) layers.get(0).deepCopy()).put("id", "hole-" + i));
    assertDoesNotThrow(() -> R12RecipeTest.normalize(recipe));
    ObjectNode brush = Json.obj().put("kind", "BRUSH").put("version", 1).put("inverted", false);
    ArrayNode strokes = brush.putArray("strokes");
    for (int i = 0; i < 5; i++) {
      ObjectNode stroke = strokes.addObject().put("mode", "ADD").put("radius", .02)
          .put("hardness", 1).put("opacity", 1);
      ArrayNode strokePoints = stroke.putArray("points");
      for (int j = 0; j < (i == 4 ? 1 : 256); j++) strokePoints.addArray().add(.5).add(.5);
    }
    ((ObjectNode) layers.get(0)).set("mask", brush);
    ApiException error = assertThrows(ApiException.class, () -> R12RecipeTest.normalize(recipe));
    assertTrue(error.getMessage().contains("8192"));
  }
}

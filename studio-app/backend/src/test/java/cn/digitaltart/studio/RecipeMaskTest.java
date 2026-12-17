package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.node.*;
import org.junit.jupiter.api.Test;

class RecipeMaskTest {
  private final Recipe recipes = new Recipe();
  private ObjectNode layer() {
    return (ObjectNode) Json.read("""
      {"id":"m1","kind":"LOCAL_EXPOSURE","version":1,"enabled":true,"exposureEv":0.5,"mask":{"kind":"RADIAL","x1":0.25,"y1":0.25,"x2":0.75,"y2":0.75,"feather":0.5,"inverted":false}}
      """);
  }
  private ObjectNode with(ObjectNode layer) {
    ObjectNode recipe = recipes.defaults("p", "sha", 1);
    ((ArrayNode) recipe.get("localAdjustments")).add(layer);
    return recipe;
  }
  @Test void roundTripsRadialAndLinearWithoutChangingOtherEdits() {
    ObjectNode recipe = with(layer());
    ObjectNode linear = layer().put("id", "m2").put("enabled", false).put("exposureEv", -2);
    ((ObjectNode) linear.get("mask")).put("kind", "LINEAR").put("inverted", true);
    ((ArrayNode) recipe.get("localAdjustments")).add(linear);
    ((ObjectNode) recipe.get("framing")).put("rotateQuarterTurns", 3).put("flipX", true);
    ObjectNode actual = recipes.normalize(recipe,"p","sha",1);
    assertTrue(recipe.equals((a,b) -> a.isNumber() && b.isNumber() ? Double.compare(a.doubleValue(),b.doubleValue()) : a.equals(b) ? 0 : 1, actual));
    assertEquals(actual, recipes.normalize(actual,"p","sha",1));
    assertNotEquals(Json.hash(Json.canonical(recipe)), Json.hash(Json.canonical(recipes.defaults("p","sha",1))));
  }
  @Test void rejectsUnknownAndMalformedLayersEvenWhenDisabled() {
    for (String field : new String[]{"id","kind","version","enabled","exposureEv","mask"}) {
      ObjectNode n = layer(); n.remove(field);
      assertThrows(ApiException.class, () -> recipes.normalize(with(n),"p","sha",1), field);
    }
    for (String json : new String[]{"{\"kind\":\"SKY\"}","{\"x2\":0.25}","{\"feather\":true}","{\"inverted\":1}","{\"x1\":-0.1}","{\"unexpected\":0}"}) {
      ObjectNode n = layer().put("enabled",false);
      ((ObjectNode)n.get("mask")).setAll((ObjectNode)Json.read(json));
      assertThrows(ApiException.class, () -> recipes.normalize(with(n),"p","sha",1));
    }
    ObjectNode n = layer().put("exposureEv", 5.01);
    assertThrows(ApiException.class, () -> recipes.normalize(with(n),"p","sha",1));
  }
  @Test void rejectsDuplicateIdsOversizedAndDegenerateLinearMasks() {
    ObjectNode recipe = with(layer());
    ((ArrayNode)recipe.get("localAdjustments")).add(layer());
    assertThrows(ApiException.class, () -> recipes.normalize(recipe,"p","sha",1));
    ObjectNode oversized = recipes.defaults("p","sha",1);
    for(int i=0;i<9;i++) ((ArrayNode)oversized.get("localAdjustments")).add(layer().put("id","m"+i));
    assertThrows(ApiException.class, () -> recipes.normalize(oversized,"p","sha",1));
    ObjectNode n = layer();
    ((ObjectNode)n.get("mask")).put("kind","LINEAR").put("x2",.25).put("y2",.25);
    assertThrows(ApiException.class, () -> recipes.normalize(with(n),"p","sha",1));
  }
}

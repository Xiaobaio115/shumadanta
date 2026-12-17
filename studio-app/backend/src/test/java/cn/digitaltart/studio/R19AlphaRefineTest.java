package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;

class R19AlphaRefineTest {
  static ObjectNode stroke() {
    ObjectNode s=Json.obj().put("mode","ERASE").put("radius",.05).put("hardness",.5).put("opacity",1.0);
    s.putArray("points").add(Json.M.createArrayNode().add(.3).add(.4)); return s;
  }
  static ObjectNode mask() {
    ObjectNode m=R14AlphaMaskTest.alpha("HAIR").put("version",2); m.putArray("strokes").add(stroke()); return m;
  }
  @Test void legacyHashAndFieldsRemainUnchangedAndRefinementRoundTrips() {
    ObjectNode legacy=R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(R14AlphaMaskTest.alpha("HAIR")));
    assertFalse(legacy.at(R14AlphaMaskTest.MASK).has("strokes"));
    ObjectNode refined=R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(mask()));
    assertEquals(mask(),refined.at(R14AlphaMaskTest.MASK));
    assertEquals(refined,R14AlphaMaskTest.normalize(refined));
    assertNotEquals(Json.hash(Json.canonical(legacy)),Json.hash(Json.canonical(refined)));
    ObjectNode m=(ObjectNode)refined.at(R14AlphaMaskTest.MASK); m.remove("strokes"); m.put("version",1);
    assertEquals(Json.canonical(legacy),Json.canonical(R14AlphaMaskTest.normalize(refined)));
  }
  @Test void strictVersionAndStrokeContractsEvenForDisabledLayers() {
    for (String value:List.of("2.0","4294967298","true","\"2\"","3","null")) {
      ObjectNode m=mask(); m.set("version",Json.read(value));
      assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m)));
    }
    ObjectNode missing=mask(); missing.remove("strokes");
    assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(missing)));
    ObjectNode v1=mask().put("version",1);
    assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(v1)));
    for(JsonNode invalid:List.of(NullNode.instance,Json.obj(),Json.M.createArrayNode().add(stroke().put("radius",0)),Json.M.createArrayNode().add(stroke().put("unknown",true)))) {
      ObjectNode m=mask(); m.set("strokes",invalid);
      assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m)));
    }
  }
  @Test void alphaRepairsSharePerMaskAndWholeRecipeBudgets() {
    ObjectNode m=mask(); ArrayNode strokes=m.putArray("strokes");
    for(int i=0;i<8;i++) { ObjectNode s=stroke(); ArrayNode points=s.putArray("points"); for(int j=0;j<256;j++)points.add(Json.M.createArrayNode().add(.2).add(.2)); strokes.add(s); }
    ObjectNode r=R14AlphaMaskTest.recipe(m); R14AlphaMaskTest.normalize(r);
    ArrayNode layers=(ArrayNode)r.get("localAdjustments"); ObjectNode layer=(ObjectNode)layers.get(0);
    for(int i=1;i<5;i++)layers.add(layer.deepCopy().put("id","s"+i));
    assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(r));
    ObjectNode many=mask(); ArrayNode more=many.putArray("strokes"); for(int i=0;i<65;i++)more.add(stroke());
    assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(many)));
  }
  @Test void olderOrSplitWorkersCannotClaimRefinedRecipes() {
    WorkerRegistry registry=new WorkerRegistry();
    JsonNode decoders=Json.M.createArrayNode().add("PNG");
    ObjectNode r=R14AlphaMaskTest.recipe(mask());
    WorkerRegistry.Worker old=new WorkerRegistry.Worker(Set.of("PREVIEW","EXPORT","SUBJECT_SEGMENT"),Json.obj(),decoders,Instant.now());
    registry.workers.put("old",old);
    assertFalse(registry.acceptsRender(old,"PREVIEW","PNG",r));
    assertFalse(registry.supports("MASK_REFINE","PNG"));
    assertEquals("MASK_REFINE_UNAVAILABLE",assertThrows(ApiException.class,()->registry.requireRender("EXPORT","PNG",r)).code);
    WorkerRegistry.Worker ready=new WorkerRegistry.Worker(Set.of("PREVIEW","EXPORT","SUBJECT_SEGMENT","MASK_REFINE"),Json.obj(),decoders,Instant.now());
    registry.workers.put("ready",ready);
    assertTrue(registry.acceptsRender(ready,"PREVIEW","PNG",r));
    assertTrue(registry.supports("MASK_REFINE","PNG"));
    registry.requireRender("EXPORT","PNG",r);
    assertTrue(Recipe.requiresMaskRefine(r));
  }
}

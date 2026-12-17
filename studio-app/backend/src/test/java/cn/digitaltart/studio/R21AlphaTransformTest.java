package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
class R21AlphaTransformTest {
  static ObjectNode mask() { return R19AlphaRefineTest.mask().put("version",3).put("offsetX",.2).put("offsetY",-.3); }
  @Test void roundTripAndHashIncludeTranslationWithoutChangingLegacy() {
    ObjectNode original=R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(R19AlphaRefineTest.mask()));
    ObjectNode moved=R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(mask()));
    assertEquals(mask(),moved.at(R14AlphaMaskTest.MASK)); assertEquals(moved,R14AlphaMaskTest.normalize(moved));
    assertNotEquals(Json.hash(Json.canonical(original)),Json.hash(Json.canonical(moved)));
    assertTrue(Recipe.requiresMaskTransform(moved));assertTrue(Recipe.requiresMaskRefine(moved));
    assertFalse(Recipe.requiresMaskTransform(original));
  }
  @Test void strictFieldsAndRangesIncludeDisabledLayers() {
    for(String key:List.of("offsetX","offsetY","strokes")) {ObjectNode m=mask();m.remove(key);assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m)));}
    for(String val:List.of("true","null","\".1\"","1.01","-1.01")) {ObjectNode m=mask();m.set("offsetX",Json.read(val));assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m)));}
    for(int v:List.of(1,2,4)) {ObjectNode m=mask().put("version",v);assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m)));}
  }
  @Test void onlyV3PermitsLocalRepairsOutsideOriginalFrame() {
    ObjectNode m=mask();((ObjectNode)m.at("/strokes/0")).putArray("points").add(Json.M.createArrayNode().add(-.8).add(1.8));
    R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m));
    ObjectNode legacy=m.deepCopy().put("version",2);legacy.remove(List.of("offsetX","offsetY"));
    assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(legacy)));
    ((ObjectNode)m.at("/strokes/0")).putArray("points").add(Json.M.createArrayNode().add(-1.01).add(.5));
    assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m)));
  }
  @Test void oldAndSplitWorkersCannotClaimMovedRecipes() {
    WorkerRegistry r=new WorkerRegistry();JsonNode decoders=Json.M.createArrayNode().add("PNG");ObjectNode recipe=R14AlphaMaskTest.recipe(mask());
    WorkerRegistry.Worker old=new WorkerRegistry.Worker(Set.of("PREVIEW","EXPORT","SUBJECT_SEGMENT","MASK_REFINE"),Json.obj(),decoders,Instant.now());
    r.workers.put("old",old);assertFalse(r.acceptsRender(old,"EXPORT","PNG",recipe));assertFalse(r.supports("MASK_TRANSFORM","PNG"));
    r.workers.put("split",new WorkerRegistry.Worker(Set.of("MASK_TRANSFORM"),Json.obj(),decoders,Instant.now()));
    assertFalse(r.supports("MASK_TRANSFORM","PNG"));assertEquals("MASK_TRANSFORM_UNAVAILABLE",assertThrows(ApiException.class,()->r.requireRender("PREVIEW","PNG",recipe)).code);
    WorkerRegistry.Worker ready=new WorkerRegistry.Worker(Set.of("PREVIEW","EXPORT","SUBJECT_SEGMENT","MASK_REFINE","MASK_TRANSFORM"),Json.obj(),decoders,Instant.now());
    r.workers.put("ready",ready);assertTrue(r.supports("MASK_TRANSFORM","PNG"));r.requireRender("EXPORT","PNG",recipe);
  }
}

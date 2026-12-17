package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
class R29AlphaAffineTest {
  static ObjectNode mask() { return R21AlphaTransformTest.mask().put("version",4).put("scale",.25).put("rotation",83.0); }
  @Test void roundTripAndHashRequireDedicatedCapability() {
    ObjectNode r=R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(mask()));
    assertEquals(mask(),r.at(R14AlphaMaskTest.MASK)); assertEquals(r,R14AlphaMaskTest.normalize(r));
    assertTrue(Recipe.requiresMaskAffine(r));assertTrue(Recipe.requiresMaskTransform(r));assertTrue(Recipe.requiresMaskRefine(r));
    assertFalse(Recipe.requiresMaskAffine(R14AlphaMaskTest.recipe(R21AlphaTransformTest.mask())));
    assertNotEquals(Json.hash(Json.canonical(r)),Json.hash(Json.canonical(R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(mask().put("rotation",84))))));
  }
  @Test void strictRangesAndFields() {
    for(String key:List.of("offsetX","offsetY","strokes","scale","rotation")) {ObjectNode m=mask();m.remove(key);assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m)));}
    for(String value:List.of("true","null","\"1\"","0.249","4.001")) {ObjectNode m=mask();m.set("scale",Json.read(value));assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m)));}
    for(double angle:List.of(-180.01,180.01)) assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(mask().put("rotation",angle))));
  }
  @Test void inverseRepairsHaveVersionedBounds() {
    ObjectNode m=mask(); ObjectNode stroke=(ObjectNode)m.at("/strokes/0");stroke.put("radius",.0005).putArray("points").add(Json.M.createArrayNode().add(-100).add(100));
    R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m));
    ObjectNode old=m.deepCopy().put("version",3);old.remove(List.of("scale","rotation"));
    assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(old)));
    stroke.put("radius",2);R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m));
    stroke.put("radius",2.001);assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m)));
  }
  @Test void oldAndSplitWorkersCannotClaimAffineRecipes() {
    WorkerRegistry r=new WorkerRegistry();JsonNode decoders=Json.M.createArrayNode().add("PNG");ObjectNode recipe=R14AlphaMaskTest.recipe(mask());
    Set<String> caps=new HashSet<>(Set.of("PREVIEW","EXPORT","SUBJECT_SEGMENT","MASK_REFINE","MASK_TRANSFORM"));
    WorkerRegistry.Worker old=new WorkerRegistry.Worker(Set.copyOf(caps),Json.obj(),decoders,Instant.now());
    r.workers.put("old",old);assertFalse(r.acceptsRender(old,"EXPORT","PNG",recipe));
    r.workers.put("split",new WorkerRegistry.Worker(Set.of("MASK_AFFINE"),Json.obj(),decoders,Instant.now()));
    assertFalse(r.supports("MASK_AFFINE","PNG"));assertEquals("MASK_AFFINE_UNAVAILABLE",assertThrows(ApiException.class,()->r.requireRender("PREVIEW","PNG",recipe)).code);
    caps.add("MASK_AFFINE");r.workers.put("ready",new WorkerRegistry.Worker(Set.copyOf(caps),Json.obj(),decoders,Instant.now()));
    assertTrue(r.supports("MASK_AFFINE","PNG"));r.requireRender("EXPORT","PNG",recipe);
  }
}

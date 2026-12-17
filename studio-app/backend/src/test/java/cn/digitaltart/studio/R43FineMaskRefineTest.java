package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;

class R43FineMaskRefineTest {
  static ObjectNode fine(int version, double radius) {
    ObjectNode m = version == 4 ? R29AlphaAffineTest.mask() : version == 3 ? R21AlphaTransformTest.mask() : R19AlphaRefineTest.mask();
    ((ObjectNode)m.at("/strokes/0")).put("radius",radius);
    return R14AlphaMaskTest.normalize(R14AlphaMaskTest.recipe(m));
  }
  @Test void smallRadiiRoundTripWithoutChangingLegacyRecipes() {
    for (int version : List.of(2,3,4)) {
      ObjectNode r = fine(version,version==4 ? .0000025 : .00001);
      assertEquals(r,R14AlphaMaskTest.normalize(r)); assertTrue(Recipe.requiresFineMaskRefine(r));
      ((ObjectNode)r.at("/localAdjustments/0")).put("enabled",false);
      assertTrue(Recipe.requiresFineMaskRefine(r));
      assertFalse(Recipe.requiresFineMaskRefine(fine(version,version==4 ? .0005 : .002)));
    }
  }
  @Test void lowerBoundsRemainStrict() {
    for (int version : List.of(2,3,4)) {
      ObjectNode r=fine(version,.01);
      ((ObjectNode)r.at(R14AlphaMaskTest.MASK+"/strokes/0")).put("radius",version==4 ? .00000249 : .0000099);
      assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(r));
    }
    ObjectNode r=fine(2,.001);
    ObjectNode mask=(ObjectNode)r.at(R14AlphaMaskTest.MASK);
    mask.put("kind","BRUSH").put("version",1);mask.remove(List.of("feather","classes"));
    assertThrows(ApiException.class,()->R14AlphaMaskTest.normalize(r));
  }
  @Test void oneWorkerMustSupportFineRepairsAndAllOtherFeatures() {
    WorkerRegistry registry=new WorkerRegistry();JsonNode decoders=Json.M.createArrayNode().add("PNG");
    Set<String> caps=new HashSet<>(Set.of("PREVIEW","EXPORT","SUBJECT_SEGMENT","MASK_REFINE","MASK_TRANSFORM","MASK_AFFINE"));
    WorkerRegistry.Worker old=new WorkerRegistry.Worker(Set.copyOf(caps),Json.obj(),decoders,Instant.now());
    registry.workers.put("old",old);
    ObjectNode r=fine(4,1.0/4024/4);
    assertTrue(registry.acceptsRender(old,"PREVIEW","PNG",fine(4,.0005)));
    assertFalse(registry.acceptsRender(old,"PREVIEW","PNG",r));
    registry.workers.put("split",new WorkerRegistry.Worker(Set.of("MASK_FINE_REFINE"),Json.obj(),decoders,Instant.now()));
    assertFalse(registry.supports("MASK_FINE_REFINE","PNG"));
    assertEquals("MASK_FINE_REFINE_UNAVAILABLE",assertThrows(ApiException.class,()->registry.requireRender("EXPORT","PNG",r)).code);
    caps.add("MASK_FINE_REFINE");
    registry.workers.put("ready",new WorkerRegistry.Worker(Set.copyOf(caps),Json.obj(),decoders,Instant.now()));
    assertTrue(registry.supports("MASK_FINE_REFINE","PNG")); registry.requireRender("PREVIEW","PNG",r);registry.requireRender("EXPORT","PNG",r);
    registry.workers.put("ready",new WorkerRegistry.Worker(Set.copyOf(caps),Json.obj(),decoders,Instant.now().minusSeconds(40)));
    assertThrows(ApiException.class,()->registry.requireRender("EXPORT","PNG",r));
  }
}

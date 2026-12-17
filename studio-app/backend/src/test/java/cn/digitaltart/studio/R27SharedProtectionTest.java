package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.node.*;
import java.time.Instant;
import java.util.Set;
import org.junit.jupiter.api.Test;

class R27SharedProtectionTest {
  static ObjectNode recipe() {
    ObjectNode r = R10RecipeTest.recipe();
    ((ObjectNode)r.at("/localAdjustments/0/params")).putObject("sharedProtection").put("version",1).put("enabled",true);
    return r;
  }
  @Test void strictOptionalContractAndLegacyAbsence() {
    var r=recipe(); var copy=r.deepCopy();
    assertEquals(copy.at("/localAdjustments/0/params"),R10RecipeTest.normalize(r).at("/localAdjustments/0/params")); assertEquals(copy,r);
    assertTrue(Recipe.requiresSharedFaceProtection(r));
    ((ObjectNode)r.at("/localAdjustments/0/params/sharedProtection")).put("enabled",false);
    assertEquals(r.at("/localAdjustments/0/params"),R10RecipeTest.normalize(r).at("/localAdjustments/0/params")); assertTrue(Recipe.requiresSharedFaceProtection(r));
    ((ObjectNode)r.at("/localAdjustments/0/params")).remove("sharedProtection");
    assertFalse(Recipe.requiresSharedFaceProtection(r));
    assertFalse(R10RecipeTest.normalize(r).at("/localAdjustments/0/params").has("sharedProtection"));
  }
  @Test void malformedDisabledValuesAreNotDiscarded() {
    for (String raw : new String[]{"null","true","[]","{}","{\"version\":1.0,\"enabled\":true}","{\"version\":2,\"enabled\":true}","{\"version\":true,\"enabled\":true}","{\"version\":1,\"enabled\":0}","{\"version\":1,\"enabled\":false,\"extra\":1}"}) {
      var r=recipe(); ((ObjectNode)r.at("/localAdjustments/0")).put("enabled",false);
      ((ObjectNode)r.at("/localAdjustments/0/params")).set("sharedProtection",Json.read(raw));
      assertThrows(ApiException.class,()->R10RecipeTest.normalize(r),raw);
    }
  }
  static WorkerRegistry.Worker worker(String decoder,String... caps) {
    return new WorkerRegistry.Worker(Set.of(caps),Json.obj(),Json.M.createArrayNode().add(decoder),Instant.now());
  }
  @Test void renderRequiresSameWorkerForEveryCapabilityAndDecoder() {
    var registry=new WorkerRegistry(); var r=recipe();
    var legacy=worker("PNG","PREVIEW","EXPORT","FACE_PROTECTION","SKIN_RANGE");
    registry.workers.put("old",legacy);
    assertFalse(registry.acceptsRender(legacy,"PREVIEW","PNG",r));
    var other=worker("JPEG","PREVIEW","EXPORT","FACE_PROTECTION","SKIN_RANGE","SHARED_FACE_PROTECTION");
    registry.workers.put("other",other);
    assertThrows(ApiException.class,()->registry.requireRender("EXPORT","PNG",r));
    var current=worker("PNG","PREVIEW","EXPORT","FACE_PROTECTION","SKIN_RANGE","SHARED_FACE_PROTECTION");
    registry.workers.put("current",current);
    assertTrue(registry.acceptsRender(current,"PREVIEW","PNG",r));
    assertDoesNotThrow(()->registry.requireRender("EXPORT","PNG",r));
    assertTrue(registry.supports("SHARED_FACE_PROTECTION","PNG"));
    registry.workers.clear(); registry.workers.put("partial",worker("PNG","SHARED_FACE_PROTECTION"));
    assertFalse(registry.supports("SHARED_FACE_PROTECTION","PNG"));
  }
}

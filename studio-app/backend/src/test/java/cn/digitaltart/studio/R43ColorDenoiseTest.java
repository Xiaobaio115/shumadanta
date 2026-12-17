package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;
import java.util.Set;
import org.junit.jupiter.api.Test;

class R43ColorDenoiseTest {
  final Recipe recipes = new Recipe();
  ObjectNode base() { return recipes.defaults("photo", "hash", 1); }
  ObjectNode normalize(JsonNode r) { return recipes.normalize(r, "photo", "hash", 1); }
  ObjectNode option(double amount) { return Json.obj().put("method", "CHROMA_LOCAL_V1").put("amount", amount); }
  @Test void optionalCanonicalVersionAndLegacyHashAreStable() {
    ObjectNode old = normalize(base()); String hash = Json.hash(Json.canonical(old));
    assertFalse(normalize(old).get("detail").has("colorDenoise"));
    assertEquals(hash, Json.hash(Json.canonical(normalize(old))));
    for (double amount : new double[]{0,.75,1}) {
      ObjectNode input=old.deepCopy(); ((ObjectNode)input.get("detail")).set("colorDenoise",option(amount));
      ObjectNode result=normalize(input);
      assertEquals(amount,result.at("/detail/colorDenoise/amount").asDouble());
      assertEquals(result,normalize(result));assertNotEquals(hash,Json.hash(Json.canonical(result)));
      assertTrue(Recipe.requiresColorDenoise(result));
    }
    assertEquals(hash,Json.hash(Json.canonical(old)));
  }
  @Test void rejectsUnknownIncompleteAndInvalidNumbersEvenAtZero() {
    for (String json : new String[]{"null","true","0","[]","{}","{\"amount\":0}",
        "{\"method\":\"CHROMA_LOCAL_V1\"}","{\"method\":\"CHROMA_LOCAL_V2\",\"amount\":0}",
        "{\"method\":\"CHROMA_LOCAL_V1\",\"amount\":0,\"other\":0}"}) {
      ObjectNode r=base();((ObjectNode)r.get("detail")).set("colorDenoise",Json.read(json));
      assertThrows(ApiException.class,()->normalize(r),json);
    }
    for (String value : new String[]{"null","true","\"0.5\"","[]","{}","-0.01","1.01","1e999"}) {
      ObjectNode r=base(),o=option(0);o.set("amount",Json.read(value));((ObjectNode)r.get("detail")).set("colorDenoise",o);
      assertThrows(ApiException.class,()->normalize(r),value);
    }
  }
  @Test void requiresSameOnlineWorkerToUnderstandContractEvenAtZero() {
    WorkerRegistry registry=new WorkerRegistry();ObjectNode r=base();
    var old=new WorkerRegistry.Worker(Set.of("PREVIEW","EXPORT"),Json.obj(),Json.M.createArrayNode().add("PNG"),Instant.now());
    assertTrue(registry.acceptsRender(old,"EXPORT","PNG",r));
    ((ObjectNode)r.get("detail")).set("colorDenoise",option(0));
    registry.workers.put("old",old);assertFalse(registry.acceptsRender(old,"EXPORT","PNG",r));
    assertEquals("COLOR_DENOISE_UNAVAILABLE",assertThrows(ApiException.class,()->registry.requireRender("EXPORT","PNG",r)).code);
    var ready=new WorkerRegistry.Worker(Set.of("PREVIEW","EXPORT","COLOR_DENOISE_V1"),Json.obj(),Json.M.createArrayNode().add("PNG"),Instant.now());
    registry.workers.put("ready",ready);assertTrue(registry.acceptsRender(ready,"EXPORT","PNG",r));
    assertFalse(registry.acceptsRender(ready,"EXPORT","RAW",r));
    assertDoesNotThrow(()->registry.requireRender("PREVIEW","PNG",r));
  }
}

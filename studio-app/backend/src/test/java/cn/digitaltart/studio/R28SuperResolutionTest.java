package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

class R28SuperResolutionTest {
  static ObjectNode recipe() {
    var r=new Recipe().defaults("photo","hash",1);
    ((ObjectNode)r.at("/detail/superResolution")).put("enabled",true).put("modelId","fsrcnn-x2-v1"); return r;
  }
  @Test void strictModelContractAndLegacyReplay() {
    var r=recipe();var before=r.deepCopy();var normalized=R10RecipeTest.normalize(r);assertEquals(r.get("detail"),normalized.get("detail"));assertEquals(normalized,R10RecipeTest.normalize(normalized));assertEquals(before,r);
    assertTrue(Recipe.requiresSuperResolution(r));
    for(String raw:new String[]{"null","[]","true","{\"enabled\":1}","{\"enabled\":true}","{\"enabled\":true,\"modelId\":\"other\"}","{\"enabled\":false,\"modelId\":\"fsrcnn-x2-v1\"}","{\"scale\":true}","{\"scale\":4}","{\"extra\":0}"}) {
      var bad=recipe();((ObjectNode)bad.get("detail")).set("superResolution",Json.read(raw));assertThrows(ApiException.class,()->R10RecipeTest.normalize(bad),raw);
    }
    var old=new Recipe().defaults("photo","hash",1);assertEquals(old.get("detail"),R10RecipeTest.normalize(old).get("detail"));assertFalse(Recipe.requiresSuperResolution(old));
  }
  @Test void sameWorkerAndDecoderRequired() {
    var registry=new WorkerRegistry();var r=recipe();
    var old=R27SharedProtectionTest.worker("PNG","PREVIEW","EXPORT");registry.workers.put("old",old);
    var other=R27SharedProtectionTest.worker("JPEG","PREVIEW","EXPORT","SUPER_RESOLUTION");registry.workers.put("other",other);
    assertFalse(registry.acceptsRender(old,"EXPORT","PNG",r));assertThrows(ApiException.class,()->registry.requireRender("EXPORT","PNG",r));
    registry.workers.put("new",R27SharedProtectionTest.worker("PNG","PREVIEW","EXPORT","SUPER_RESOLUTION"));assertDoesNotThrow(()->registry.requireRender("EXPORT","PNG",r));
    registry.workers.clear();registry.workers.put("bad",R27SharedProtectionTest.worker("PNG","SUPER_RESOLUTION"));assertFalse(registry.supports("SUPER_RESOLUTION","PNG"));
  }
}

package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
class R33ImageBackgroundTest {
  static ObjectNode background(String blob) {return Json.obj().put("mode","IMAGE").put("foregroundMaskId","mask").put("backgroundBlobId",blob).put("positionX",.5).put("positionY",.5);}
  static ObjectNode recipe() {
    var r=new Recipe().defaults("photo","hash",1);
    r.putArray("localAdjustments").add(R3RecipeTest.brushLayer("mask"));
    r.set("background",background("blob-id"));return r;
  }
  @Test void roundTripAndLegacy() {
    var r=recipe();assertEquals(r.get("background"),R10RecipeTest.normalize(r).get("background"));
    assertFalse(ImageBackground.required(new Recipe().defaults("photo","hash",1)));
    assertTrue(ImageBackground.required(r));
    for(String blob:List.of("","../escape","https://example.com","x".repeat(101))) {var bad=recipe();((ObjectNode)bad.get("background")).put("backgroundBlobId",blob);assertThrows(ApiException.class,()->R10RecipeTest.normalize(bad));}
  }
  @ParameterizedTest @ValueSource(strings={"mode","foregroundMaskId","backgroundBlobId","positionX","positionY"})
  void missingRejected(String field) {var r=recipe();((ObjectNode)r.get("background")).remove(field);assertThrows(ApiException.class,()->R10RecipeTest.normalize(r));}
  @ParameterizedTest @ValueSource(strings={"null","true","\"0.5\"","-0.01","1.01","1e309"})
  void invalidPosition(String raw) {var r=recipe();((ObjectNode)r.get("background")).set("positionX",Json.read(raw));assertThrows(ApiException.class,()->R10RecipeTest.normalize(r));}
  @Test void sameWorkerMustDecodeBothInputs() {
    var registry=new WorkerRegistry();var r=recipe();
    var legacy=R27SharedProtectionTest.worker("PNG","PREVIEW","EXPORT");
    var png=R27SharedProtectionTest.worker("PNG","PREVIEW","EXPORT","IMAGE_BACKGROUND");
    var jpeg=R27SharedProtectionTest.worker("JPEG","PREVIEW","EXPORT","IMAGE_BACKGROUND");
    registry.workers.put("png",png);registry.workers.put("jpeg",jpeg);
    assertFalse(registry.acceptsRender(legacy,"EXPORT","PNG",r,"PNG"));
    assertFalse(registry.acceptsRender(png,"EXPORT","PNG",r,"JPEG"));
    assertThrows(ApiException.class,()->registry.requireRender("EXPORT","PNG",r,"JPEG"));
    assertTrue(registry.acceptsRender(png,"EXPORT","PNG",r,"PNG"));
    assertDoesNotThrow(()->registry.requireRender("EXPORT","PNG",r,"PNG"));
  }
}

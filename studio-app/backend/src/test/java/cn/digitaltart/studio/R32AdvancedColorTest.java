package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
class R32AdvancedColorTest {
  static ObjectNode color() throws Exception { return (ObjectNode)Json.read(Files.readString(Path.of("../contracts/fixtures/advanced-color-v1.json"))); }
  static ObjectNode recipe() throws Exception {var r=new Recipe().defaults("photo","hash",1);r.set("advancedColor",color());return r;}
  @Test void strictRoundTripAndLegacy() throws Exception {
    var r=recipe();var normalized=R10RecipeTest.normalize(r);assertEquals(r.get("advancedColor"),normalized.get("advancedColor"));assertEquals(normalized,R10RecipeTest.normalize(normalized));
    assertFalse(R10RecipeTest.normalize(new Recipe().defaults("photo","hash",1)).has("advancedColor"));
    ((ObjectNode)normalized.get("advancedColor")).put("grain",.8);assertEquals(0,r.at("/advancedColor/grain").asInt());
    for(String raw:new String[]{"null","[]","1","true","{}","\"x\""}) {var bad=recipe();bad.set("advancedColor",Json.read(raw));assertThrows(ApiException.class,()->R10RecipeTest.normalize(bad));}
  }
  @ParameterizedTest @ValueSource(strings={"version","enabled","curves","hsl","grading","lut","vignette","grain","grainSeed"})
  void rejectsMissingEvenDisabled(String key) throws Exception {var c=color();c.put("enabled",false);c.remove(key);assertThrows(ApiException.class,()->AdvancedColor.validate(c));}
  @ParameterizedTest @ValueSource(strings={"/grain","/vignette","/grainSeed","/curves/red/0","/hsl/red/hue","/grading/shadows/hue"})
  void rejectsInvalidNumeric(String pointer) throws Exception {
    for(String raw:new String[]{"null","true","\"0\"","[]","{}","1e309"}) {
      var c=color();int i=pointer.lastIndexOf('/');var parent=c.at(pointer.substring(0,i));String key=pointer.substring(i+1);
      if(parent.isArray())((com.fasterxml.jackson.databind.node.ArrayNode)parent).set(Integer.parseInt(key),Json.read(raw));else ((ObjectNode)parent).set(key,Json.read(raw));
      assertThrows(ApiException.class,()->AdvancedColor.validate(c),pointer+raw);
    }
  }
  @Test void boundedLutFrozenAndCodePointTitle() throws Exception {
    var c=color();var lut=Json.obj().put("size",2).put("title","🙂".repeat(80)).put("amount",.7);var data=lut.putArray("data");
    for(int b=0;b<2;b++)for(int g=0;g<2;g++)for(int r=0;r<2;r++)data.addArray().add(r).add(g).add(b);
    c.set("lut",lut);assertEquals(c,AdvancedColor.validate(c));lut.put("title","🙂".repeat(81));assertThrows(ApiException.class,()->AdvancedColor.validate(c));lut.put("title","test");data.remove(0);assertThrows(ApiException.class,()->AdvancedColor.validate(c));
  }
  @Test void requiresSameRendererAndDecoderEvenDisabled() throws Exception {
    var r=recipe();((ObjectNode)r.get("advancedColor")).put("enabled",false);var registry=new WorkerRegistry();var old=R27SharedProtectionTest.worker("PNG","PREVIEW","EXPORT");registry.workers.put("old",old);
    registry.workers.put("different",R27SharedProtectionTest.worker("JPEG","PREVIEW","EXPORT","ADVANCED_COLOR"));assertFalse(registry.acceptsRender(old,"PREVIEW","PNG",r));assertThrows(ApiException.class,()->registry.requireRender("EXPORT","PNG",r));
    registry.workers.put("new",R27SharedProtectionTest.worker("PNG","PREVIEW","EXPORT","ADVANCED_COLOR"));assertDoesNotThrow(()->registry.requireRender("EXPORT","PNG",r));
    registry.workers.clear();registry.workers.put("half",R27SharedProtectionTest.worker("PNG","PREVIEW","ADVANCED_COLOR"));assertFalse(registry.supports("ADVANCED_COLOR","PNG"));
  }
}

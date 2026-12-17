package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.node.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Path;

class R30ParametricGeometryTest {
  static ObjectNode target() {return (ObjectNode)Json.read("""
    {"id":"face-width","kind":"PAIRED_RESHAPE","version":1,"enabled":true,"groupId":"face-1","feature":"FACE_WIDTH","anchors":[[0.3,0.4],[0.7,0.4]],"amount":0}
    """);}
  static ObjectNode recipe() {var r=new Recipe().defaults("photo","hash",1);((ArrayNode)r.at("/geometry/targets")).add(target());return r;}
  static ObjectNode first(ObjectNode r){return (ObjectNode)r.at("/geometry/targets/0");}
  @Test void preservesTargetsAndLegacyCanonicalRecipe() {
    var r=recipe();var before=r.deepCopy();var out=R10RecipeTest.normalize(r);assertEquals(before,r);assertEquals(r.get("geometry"),out.get("geometry"));assertEquals(out,R10RecipeTest.normalize(out));assertTrue(Recipe.requiresParametricReshape(r));
    var old=new Recipe().defaults("photo","hash",1);assertFalse(Recipe.requiresParametricReshape(old));assertFalse(Recipe.requiresParametricReshape(Json.obj()));assertEquals(old.get("geometry"),R10RecipeTest.normalize(old).get("geometry"));
    ((ObjectNode)out.at("/geometry/targets/0")).put("amount",.3);assertEquals(0,r.at("/geometry/targets/0/amount").asDouble());
  }
  @Test void requiresEveryFieldAndRejectsUnknownData() {
    for(String key:new String[]{"id","kind","version","enabled","groupId","feature","anchors","amount"}){var r=recipe();first(r).remove(key);assertThrows(ApiException.class,()->R10RecipeTest.normalize(r),key);}
    for(String raw:new String[]{"null","{}","[]","true","\"face\""}){var r=recipe();((ArrayNode)r.at("/geometry/targets")).set(0,Json.read(raw));assertThrows(ApiException.class,()->R10RecipeTest.normalize(r),raw);}
    var r=recipe();first(r).put("future",0);assertThrows(ApiException.class,()->R10RecipeTest.normalize(r));
  }
  @Test void strictTypesBoundsAndUnicodeIdsEvenDisabled() {
    for(String key:new String[]{"amount","version","enabled","id","groupId","anchors"})for(String raw:new String[]{"null","[]","{}","true","\"0\""}) {
      if(key.equals("enabled")&&raw.equals("true")|| (key.equals("id")||key.equals("groupId"))&&raw.equals("\"0\""))continue;
      var r=recipe();first(r).put("enabled",false).set(key,Json.read(raw));assertThrows(ApiException.class,()->R10RecipeTest.normalize(r),key+raw);
    }
    for(double amount:new double[]{-1.00001,1.00001,Double.NaN,Double.POSITIVE_INFINITY}){var r=recipe();first(r).put("amount",amount);assertThrows(ApiException.class,()->R10RecipeTest.normalize(r));}
    for(String bad:new String[]{""," ","\u3000","\u0085","🙂".repeat(101)}){var r=recipe();first(r).put("id",bad);assertThrows(ApiException.class,()->R10RecipeTest.normalize(r));}
    var r=recipe();first(r).put("id","🙂".repeat(100));assertDoesNotThrow(()->R10RecipeTest.normalize(r));
  }
  @Test void featurePairCountsDuplicatesAndCapacity() {
    for(String feature:new String[]{"FACE_WIDTH","JAW_WIDTH","CHIN_LENGTH","EYE_WIDTH","EYE_HEIGHT","NOSE_WIDTH","LIP_WIDTH","SHOULDERS","WAIST","HIPS","LIMB"}){
      var r=recipe();first(r).put("feature",feature);if(feature.startsWith("EYE_"))first(r).set("anchors",Json.read("[[0.2,0.3],[0.4,0.3],[0.6,0.3],[0.8,0.3]]"));assertDoesNotThrow(()->R10RecipeTest.normalize(r),feature);
    }
    for(String anchors:new String[]{"[]","[[0,0],[0,0]]","[[0,0],[1,1,1]]","[[false,0],[1,1]]","[[0,0],[1.01,1]]"}){var r=recipe();first(r).set("anchors",Json.read(anchors));assertThrows(ApiException.class,()->R10RecipeTest.normalize(r));}
    var r=recipe();var a=(ArrayNode)r.at("/geometry/targets");a.removeAll();for(int i=0;i<32;i++)a.add(target().put("id","t"+i).put("groupId","g"+i));assertDoesNotThrow(()->R10RecipeTest.normalize(r));a.add(target());assertThrows(ApiException.class,()->R10RecipeTest.normalize(r));a.remove(32);((ObjectNode)a.get(31)).put("groupId","g0");assertThrows(ApiException.class,()->R10RecipeTest.normalize(r));((ObjectNode)a.get(31)).put("groupId","g31").put("id","t0");assertThrows(ApiException.class,()->R10RecipeTest.normalize(r));
  }
  @Test void requiresSameWorkerCapabilityAndDecoderIncludingZeroTargets() {
    var registry=new WorkerRegistry();var r=recipe();var old=R27SharedProtectionTest.worker("PNG","PREVIEW","EXPORT");registry.workers.put("old",old);
    registry.workers.put("other",R27SharedProtectionTest.worker("JPEG","PREVIEW","EXPORT","PARAMETRIC_RESHAPE"));assertFalse(registry.acceptsRender(old,"EXPORT","PNG",r));
    var error=assertThrows(ApiException.class,()->registry.requireRender("EXPORT","PNG",r));assertEquals("PARAMETRIC_RESHAPE_UNAVAILABLE",error.code);
    registry.workers.put("new",R27SharedProtectionTest.worker("PNG","PREVIEW","EXPORT","PARAMETRIC_RESHAPE"));assertDoesNotThrow(()->registry.requireRender("EXPORT","PNG",r));
    registry.workers.clear();registry.workers.put("bad",R27SharedProtectionTest.worker("PNG","PARAMETRIC_RESHAPE"));assertFalse(registry.supports("PARAMETRIC_RESHAPE","PNG"));
  }
  @Test void registrationEnforcesPreviewAndExport(@TempDir Path temp)throws Exception {
    var store=new Store(temp.toString());try(var db=new Database(store)){var recipes=new Recipe();var jobs=new Jobs(db,new Catalog(db,store,recipes),store,recipes);
      for(String[] caps:new String[][]{{"PARAMETRIC_RESHAPE"},{"PREVIEW","PARAMETRIC_RESHAPE"},{"EXPORT","PARAMETRIC_RESHAPE"}})assertThrows(ApiException.class,()->jobs.register(R14WorkerCapabilityTest.registration(caps)));
      jobs.register(R14WorkerCapabilityTest.registration("PREVIEW","EXPORT","PARAMETRIC_RESHAPE"));assertTrue(jobs.supports("PARAMETRIC_RESHAPE","PNG"));
    }
  }
}

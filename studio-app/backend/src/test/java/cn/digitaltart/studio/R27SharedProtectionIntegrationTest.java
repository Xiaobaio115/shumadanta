package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

class R27SharedProtectionIntegrationTest {
  @TempDir Path temp;
  R9FaceProtectionIntegrationTest h;
  @BeforeEach void open() throws Exception { h=new R9FaceProtectionIntegrationTest();h.temp=temp;h.open(); }
  @AfterEach void close() { if(h!=null)h.close(); }
  @Test void plainRadialSharedOnlyRecipeGatesEnqueueClaimAndSurvivesRestart() throws Exception {
    var http=h.http; JsonNode photo=http.readyPhoto();
    ObjectNode r=(ObjectNode)photo.at("/currentRevision/recipe").deepCopy(),layer=R10RecipeTest.layer();
    ((ObjectNode)layer.get("params")).remove("skinRange");
    ((ObjectNode)layer.get("params")).putObject("sharedProtection").put("version",1).put("enabled",true);
    r.putArray("localAdjustments").add(layer);
    photo=http.save(photo,r).get("photo"); String id=photo.path("id").asText();
    var request=http.body(photo,r,true).put("previewQuality","EXACT");
    var denied=http.raw("POST","/api/v1/photos/"+id+"/draft-previews",Json.str(request).getBytes(StandardCharsets.UTF_8),"application/json",photo.path("version").asText());
    assertEquals(503,denied.status());assertEquals("SHARED_FACE_PROTECTION_UNAVAILABLE",denied.json().at("/error/code").asText());
    h.register("r27",List.of("PREVIEW","EXPORT","FACE_PROTECTION","SHARED_FACE_PROTECTION"),"PNG");
    JsonNode preview=h.draft(photo,r,"EXACT");
    assertTrue(h.claim(R5ReshapeIntegrationTest.WORKER).isNull());
    JsonNode claimed=h.claim("r27");assertEquals(preview.path("jobId"),claimed.at("/job/id"));
    assertTrue(claimed.at("/job/request/recipe/localAdjustments/0/params/sharedProtection/enabled").asBoolean());
    h.finishCancelled(claimed);
    http.close();http.open();
    var restored=http.get("photos/"+id);
    assertEquals(photo.at("/currentRevision/recipe"),restored.at("/currentRevision/recipe"));
    assertTrue(restored.at("/currentRevision/recipe/localAdjustments/0/params/sharedProtection/enabled").asBoolean());
  }
}

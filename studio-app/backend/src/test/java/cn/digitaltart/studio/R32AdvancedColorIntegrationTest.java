package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
class R32AdvancedColorIntegrationTest {
  @TempDir Path temp;R9FaceProtectionIntegrationTest h;
  @BeforeEach void open() throws Exception {h=new R9FaceProtectionIntegrationTest();h.temp=temp;h.open();}
  @AfterEach void close(){if(h!=null)h.close();}
  @Test void enqueueClaimPersistenceAndDisabledBlockGate() throws Exception {
    var http=h.http;JsonNode photo=http.readyPhoto();ObjectNode r=(ObjectNode)photo.at("/currentRevision/recipe").deepCopy();var color=R32AdvancedColorTest.color();color.put("enabled",false).put("grain",.3);r.set("advancedColor",color);
    photo=http.save(photo,r).get("photo");String id=photo.path("id").asText();
    var denied=http.raw("POST","/api/v1/photos/"+id+"/draft-previews",Json.str(http.body(photo,r,true).put("previewQuality","EXACT")).getBytes(StandardCharsets.UTF_8),"application/json",photo.path("version").asText());
    assertEquals(503,denied.status());assertEquals("ADVANCED_COLOR_UNAVAILABLE",denied.json().at("/error/code").asText());
    h.register("r32",List.of("PREVIEW","EXPORT","ADVANCED_COLOR"),"PNG");var preview=h.draft(photo,r,"EXACT");assertTrue(h.claim(R5ReshapeIntegrationTest.WORKER).isNull());
    var claimed=h.claim("r32");assertEquals(preview.path("jobId"),claimed.at("/job/id"));h.finishCancelled(claimed);
    http.close();http.open();assertEquals(photo.at("/currentRevision/recipe"),http.get("photos/"+id).at("/currentRevision/recipe"));
  }
}

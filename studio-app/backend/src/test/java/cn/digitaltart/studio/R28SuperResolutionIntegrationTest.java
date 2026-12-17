package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

class R28SuperResolutionIntegrationTest {
  @TempDir Path temp;
  R9FaceProtectionIntegrationTest h;
  @BeforeEach void open() throws Exception { h=new R9FaceProtectionIntegrationTest();h.temp=temp;h.open(); }
  @AfterEach void close() { if(h!=null)h.close(); }
  @Test void enqueueClaimOutputDimensionsAndRestart() throws Exception {
    var http=h.http;JsonNode photo=http.readyPhoto();
    ObjectNode r=(ObjectNode)photo.at("/currentRevision/recipe").deepCopy();
    ((ObjectNode)r.at("/detail/superResolution")).put("enabled",true).put("modelId","fsrcnn-x2-v1");
    photo=http.save(photo,r).get("photo");String id=photo.path("id").asText();
    var denied=http.raw("POST","/api/v1/photos/"+id+"/draft-previews",Json.str(http.body(photo,r,true).put("previewQuality","EXACT")).getBytes(StandardCharsets.UTF_8),"application/json",photo.path("version").asText());
    assertEquals(503,denied.status());assertEquals("SUPER_RESOLUTION_UNAVAILABLE",denied.json().at("/error/code").asText());
    h.register("r28",List.of("PREVIEW","EXPORT","SUPER_RESOLUTION"),"PNG");
    var preview=h.draft(photo,r,"EXACT");assertTrue(h.claim(R5ReshapeIntegrationTest.WORKER).isNull());
    var claimed=h.claim("r28");assertEquals(preview.path("jobId"),claimed.at("/job/id"));h.finishCancelled(claimed);
    var job=new HashMap<String,Object>();job.put("photo_id",id);job.put("request_json",Json.str(Json.obj().set("recipe",r)));
    var metadata=Json.read(Catalog.s(http.context.getBean(Catalog.class).row(id),"metadata_json"));
    var out=Json.obj().put("width",metadata.path("width").asInt()*2).put("height",metadata.path("height").asInt()*2);
    assertDoesNotThrow(()->h.jobs().validateExportDimensions(job,out));
    out.put("width",metadata.path("width").asInt());assertThrows(ApiException.class,()->h.jobs().validateExportDimensions(job,out));
    http.close();http.open();assertEquals(photo.at("/currentRevision/recipe"),http.get("photos/"+id).at("/currentRevision/recipe"));
  }
}

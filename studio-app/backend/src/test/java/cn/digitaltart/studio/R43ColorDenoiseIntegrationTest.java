package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
class R43ColorDenoiseIntegrationTest {
  @TempDir Path temp;
  @Test void realRegistrationDraftAndClaimRequireTheVersionedCapability() throws Exception {
    R5ReshapeIntegrationTest http=new R5ReshapeIntegrationTest();http.temp=temp;
    try {
      http.open();var photo=http.readyPhoto();var jobs=http.context.getBean(Jobs.class);
      ObjectNode request=Json.obj().put("workerId","bad");request.putArray("capabilities").add("PREVIEW").add("COLOR_DENOISE_V1");
      assertThrows(ApiException.class,()->jobs.register(request));assertFalse(jobs.workers.containsKey("bad"));
      ObjectNode recipe=(ObjectNode)photo.at("/currentRevision/recipe").deepCopy();
      ((ObjectNode)recipe.get("detail")).set("colorDenoise",Json.obj().put("method","CHROMA_LOCAL_V1").put("amount",.75));
      String route="/api/v1/photos/"+photo.get("id").asText()+"/draft-previews";
      http.send("POST",route,http.body(photo,recipe,true),photo.get("version").asText(),503);
      http.register("INGEST","PREVIEW","EXPORT","COLOR_DENOISE_V1");
      var ticket=http.send("POST",route,http.body(photo,recipe,true),photo.get("version").asText(),202);
      http.register("INGEST","PREVIEW","EXPORT");
      var none=http.worker("jobs/claim",Json.obj().put("workerId",R5ReshapeIntegrationTest.WORKER));
      assertTrue(none.path("job").isMissingNode()||none.path("job").isNull());
      http.register("INGEST","PREVIEW","EXPORT","COLOR_DENOISE_V1");
      var claimed=http.worker("jobs/claim",Json.obj().put("workerId",R5ReshapeIntegrationTest.WORKER));
      assertEquals(ticket.path("jobId").asText(),claimed.at("/job/id").asText());
      assertEquals(.75,claimed.at("/job/request/recipe/detail/colorDenoise/amount").asDouble());
    } finally { http.close(); }
  }
}

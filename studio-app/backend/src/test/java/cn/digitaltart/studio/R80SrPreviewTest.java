package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.file.Path;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Real HTTP, SQLite and fixture artifacts. The Worker tests cover pixels. */
class R80SrPreviewTest {
  @TempDir Path temp;
  final R7PreviewQualityIntegrationTest h = new R7PreviewQualityIntegrationTest();

  @AfterEach void close() { h.close(); }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void excludeOldPolicyWhenRestoringSavedPreviewOrParentDraft(boolean draft) throws Exception {
    h.temp = temp;
    h.open();
    JsonNode photo = h.http.readyPhoto();
    String id = photo.get("id").asText();
    h.http.register("PREVIEW", "EXPORT", "SUPER_RESOLUTION");
    ObjectNode recipe = photo.at("/currentRevision/recipe").deepCopy();
    ((ObjectNode) recipe.get("detail")).putObject("superResolution")
        .put("enabled", true).put("scale", 2).put("modelId", "fsrcnn-x2-v1");
    if (!draft) photo = h.http.save(photo, recipe).get("photo");
    ObjectNode body = h.body(photo, draft);
    if (draft) body.set("recipe", recipe);
    JsonNode ticket = h.preview(photo, draft, body);
    String artifact = h.completePreview(ticket);
    if (draft) h.http.save(photo, recipe);
    h.assertPhotoPreview(id, null, null);
    String sql = "UPDATE job_attempt SET metrics_json=json_set(metrics_json,'$.superResolutionAlphaPolicy',?) WHERE job_id=?";
    String job = ticket.get("jobId").asText();
    h.http.db.execute(sql, "opaque-model-translucent-premultiplied-linear-v1", job);
    h.assertPhotoPreview(id, null, null);
    h.http.db.execute(sql, "opaque-model-translucent-premultiplied-linear-light-v2", job);
    h.assertPhotoPreview(id, artifact, "EXACT");
    h.http.close();
    h.http.open();
    h.assertPhotoPreview(id, artifact, "EXACT");
    assertEquals("SUCCEEDED", h.http.get("jobs/" + job).get("state").asText());
    h.http.db.validate();
  }
}

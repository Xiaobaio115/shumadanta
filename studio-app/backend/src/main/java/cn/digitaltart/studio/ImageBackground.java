package cn.digitaltart.studio;

import static cn.digitaltart.studio.Catalog.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.file.*;
import java.io.IOException;
import java.util.*;

/** Resolve immutable originals within the foreground project; never accept client paths. */
final class ImageBackground {
  static boolean required(JsonNode recipe) { return "IMAGE".equals(recipe.path("background").path("mode").asText()); }
  static String decoder(Map<String, Object> input) { return input == null ? null : "image/png".equals(input.get("mime")) ? "PNG" : "JPEG"; }
  static Map<String, Object> input(Catalog catalog, String project, JsonNode recipe) {
    if (!required(recipe)) return null;
    String blob = recipe.path("background").path("backgroundBlobId").asText();
    var row = catalog.db.one("SELECT b.*,p.display_name FROM file_blob b JOIN photo_asset p ON p.original_blob_id=b.id WHERE b.id=? AND p.project_id=? AND p.archived_at IS NULL AND p.import_state='READY' AND b.state='READY' AND b.mime_type IN ('image/png','image/jpeg') LIMIT 1", blob, project);
    if (row == null) throw new ApiException(400, "BACKGROUND_SOURCE_INVALID", "背景图片必须是当前项目中已解码的JPEG或PNG原件，请重新选择");
    try {
      Path file = catalog.store.resolve(s(row, "storage_key"));
      if (!s(row,"storage_key").startsWith("originals/") || !Files.isRegularFile(file) || Files.size(file) != ((Number)row.get("byte_size")).longValue())
        throw new ApiException(409, "BACKGROUND_SOURCE_MISSING", "背景原件缺失或已改变，请重新导入背景图片");
    } catch (IOException e) { throw new ApiException(409, "BACKGROUND_SOURCE_MISSING", "无法读取背景原件，请重新导入背景图片"); }
    return map("blobId", blob, "storageKey", row.get("storage_key"), "sha256", row.get("sha256"), "size", row.get("byte_size"), "mime", row.get("mime_type"), "displayName", row.get("display_name"));
  }
}

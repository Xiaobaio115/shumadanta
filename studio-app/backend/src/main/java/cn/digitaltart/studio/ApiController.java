package cn.digitaltart.studio;

import static cn.digitaltart.studio.Catalog.*;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.file.*;
import java.util.*;
import org.springframework.core.io.*;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/v1")
public class ApiController {
  final Catalog catalog;
  final Jobs jobs;
  final LocalSecurity security;
  final Database db;
  final Store store;

  public ApiController(
      Catalog catalog, Jobs jobs, LocalSecurity security, Database db, Store store) {
    this.catalog = catalog;
    this.jobs = jobs;
    this.security = security;
    this.db = db;
    this.store = store;
  }

  ResponseEntity<Object> response(Object data, HttpServletRequest request, int status) {
    return ResponseEntity.status(status)
        .cacheControl(CacheControl.noStore())
        .body(map("data", data, "requestId", request.getAttribute("requestId")));
  }

  ResponseEntity<Object> tagged(Object data, Object version, HttpServletRequest req, int status) {
    return ResponseEntity.status(status)
        .cacheControl(CacheControl.noStore())
        .eTag("\"" + version + "\"")
        .body(map("data", data, "requestId", req.getAttribute("requestId")));
  }

  @GetMapping("/system/bootstrap")
  Object bootstrap(HttpServletRequest req) {
    return response(map("nonce", security.nonce, "apiVersion", "v1"), req, 200);
  }

  @GetMapping("/system/health")
  Object health(HttpServletRequest req) {
    return response(
        map(
            "status",
            "UP",
            "workerConfigured",
            security.configured(),
            "workerOnline",
            jobs.online(),
            "databaseVersion",
            Database.CURRENT_VERSION),
        req,
        200);
  }

  @GetMapping("/system/capabilities")
  Object capabilities(HttpServletRequest req) {
    List<Object> tools = new ArrayList<>();
    boolean ready = security.configured() && jobs.online();
    for (String id :
        List.of(
            "BASIC_COLOR",
            "FRAMING",
            "JPEG_DECODE",
            "PNG_DECODE",
            "RAW_DECODE",
            "EXPORT",
            "LOCAL_CULLING",
            "FACE_DETECT",
            "FACE_LANDMARKS",
            "FACE_PROTECTION",
            "SKIN_RANGE",
            "SHARED_FACE_PROTECTION",
            "SUPER_RESOLUTION",
            "LOCAL_RETOUCH",
            "MANUAL_RESHAPE",
            "LOCAL_TINT",
            "LOCAL_BLUR",
            "LOCAL_HEAL",
            "DETAIL_ENHANCE",
            "CLARITY_PROTECTED_V1",
            "OVERLAYS",
            "AI_BEAUTIFY",
            "SUBJECT_SEGMENT",
            "MASK_REFINE",
            "MASK_FINE_REFINE",
            "MASK_TRANSFORM",
            "MASK_AFFINE",
            "PARAMETRIC_RESHAPE",
            "OBJECT_REFINE",
            "OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS",
            "AI_BACKGROUND",
            "AI_ERASE",
            "ADVANCED_COLOR",
            "IMAGE_BACKGROUND",
            "CURVES",
            "HSL",
            "LAYERS",
            "TILES_100")) {
      boolean implemented =
          Set.of("BASIC_COLOR", "FRAMING", "JPEG_DECODE", "PNG_DECODE", "RAW_DECODE", "EXPORT", "LOCAL_CULLING", "FACE_DETECT", "FACE_LANDMARKS", "FACE_PROTECTION", "SKIN_RANGE", "SHARED_FACE_PROTECTION", "SUPER_RESOLUTION", "LOCAL_RETOUCH", "MANUAL_RESHAPE",
              "LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL", "DETAIL_ENHANCE", "CLARITY_PROTECTED_V1", "OVERLAYS", "SUBJECT_SEGMENT", "OBJECT_REFINE", "OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS", "MASK_REFINE", "MASK_FINE_REFINE", "MASK_TRANSFORM", "MASK_AFFINE", "PARAMETRIC_RESHAPE", "ADVANCED_COLOR", "IMAGE_BACKGROUND", "CURVES", "HSL")
              .contains(id);
      boolean available =
          implemented
              && ready
              && switch (id) {
                case "JPEG_DECODE" -> jobs.supports("INGEST", "JPEG");
                case "PNG_DECODE" -> jobs.supports("INGEST", "PNG");
                case "RAW_DECODE" -> jobs.supports("INGEST", "RAW");
                case "EXPORT" -> jobs.supports("EXPORT", null);
                case "LOCAL_CULLING" -> jobs.supports("ANALYZE", null);
                case "OBJECT_REFINE", "OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS" -> jobs.supports(id, null);
                case "FACE_DETECT", "FACE_LANDMARKS" -> jobs.supports(id, null);
                case "FACE_PROTECTION", "SKIN_RANGE", "SHARED_FACE_PROTECTION", "SUPER_RESOLUTION", "MASK_REFINE", "MASK_FINE_REFINE", "MASK_TRANSFORM", "MASK_AFFINE", "PARAMETRIC_RESHAPE" -> jobs.supports(id, null);
                case "CLARITY_PROTECTED_V1" -> jobs.supports(id, null);
                case "IMAGE_BACKGROUND" -> jobs.supports("IMAGE_BACKGROUND", null);
                case "ADVANCED_COLOR", "CURVES", "HSL" -> jobs.supports("ADVANCED_COLOR", null);
                case "LOCAL_RETOUCH", "MANUAL_RESHAPE", "LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL", "DETAIL_ENHANCE", "OVERLAYS" -> jobs.supports("PREVIEW", null) && jobs.supports("EXPORT", null);
                default -> jobs.supports("PREVIEW", null);
              };
      tools.add(
          map(
              "toolId",
              id,
              "implementationState",
              implemented ? "IMPLEMENTED" : "PLANNED",
              "availability",
              available ? "READY" : Set.of("FACE_DETECT", "FACE_LANDMARKS").contains(id) ? "UNAVAILABLE" : implemented ? "NOT_CONFIGURED" : "BLOCKED",
              "reason",
              Set.of("ADVANCED_COLOR", "CURVES", "HSL").contains(id)
                  ? "显示sRGB域五节点曲线、八色HSL、三段分级、3D LUT、暗角与固定颗粒"
                  : id.equals("LOCAL_TINT")
                  ? "手动选区染色，可用于发色/唇色/妆容；不自动定位"
                      + (available ? "" : "；请启动支持PREVIEW和EXPORT的本机worker")
                  : id.equals("LOCAL_BLUR")
                  ? "手动选区局部柔焦，使用本机CPU滤波"
                      + (available ? "" : "；请启动支持PREVIEW和EXPORT的本机worker")
                  : id.equals("LOCAL_HEAL")
                  ? "手动取样偏移的仿制修补；非内容生成或自动祛痘"
                      + (available ? "" : "；请启动支持PREVIEW和EXPORT的本机worker")
                  : id.equals("CLARITY_PROTECTED_V1")
                  ? "版本化保护清晰度；仅显式选择此方法且清晰度大于零时启用"
                      + (available ? "；本机worker已支持预览、导出及原图解码" : "；请启动同时支持PREVIEW、EXPORT、CLARITY_PROTECTED_V1及原图解码器的本机worker")
                  : id.equals("DETAIL_ENHANCE")
                  ? "基础降噪/清晰度，使用本机CPU；不含AI超分"
                      + (available ? "" : "；请启动支持PREVIEW和EXPORT的本机worker")
                  : id.equals("OVERLAYS")
                  ? "文字与内置贴纸，最多16层；仅SYSTEM_SANS，需Windows本机Microsoft YaHei字体，缺失时返回SYSTEM_FONT_UNAVAILABLE"
                      + (available ? "" : "；请启动支持PREVIEW和EXPORT的本机worker")
                  : id.equals("MANUAL_RESHAPE")
                  ? "手动液化，拖动照片局部调整形状；不自动识别人脸，不含AI瘦脸/五官/多人识别"
                      + (available ? "" : "；请启动支持PREVIEW和EXPORT的本机worker")
                  : id.equals("LOCAL_RETOUCH")
                  ? "手动选区局部柔肤，不自动识别皮肤，不含祛痘、塑形或妆发"
                      + (available ? "" : "；请启动支持PREVIEW和EXPORT的本机worker")
                  : id.equals("SUPER_RESOLUTION")
                  ? "本机FSRCNN亮度模型2×超分，输出像素受服务预算限制；透明边缘采用预乘线性缩放，预览按全尺寸处理"
                      + (available ? "" : "；模型未通过本机自检或处理服务未就绪")
                  : id.equals("SHARED_FACE_PROTECTION")
                  ? "柔肤时同时保护其他已启用人脸选区的眼眉与嘴唇，支持随选区移动和撤销"
                      + (available ? "" : "；请更新并启动支持多人五官保护的本机worker")
                  : id.equals("SKIN_RANGE")
                  ? "手动肤色取样的色度约束，不是皮肤分割；近色衣物或背景仍可能被选中，请结合蒙版与五官保护"
                      + (available ? "" : "；请启动同时支持PREVIEW、EXPORT、SKIN_RANGE及原图解码器的本机worker")
                  : id.equals("FACE_PROTECTION")
                  ? "五点近似五官保护，请检查眼眉/嘴唇区域；不是皮肤分割"
                      + (available ? "" : "；请启动同时支持PREVIEW、EXPORT和FACE_PROTECTION的本机worker")
                  : id.equals("FACE_LANDMARKS")
                  ? "本地CPU精细五官478点定位；置信度来自YuNet候选检测，不是皮肤分割或身份识别"
                      + (available ? "" : "；请启动模型与依赖自检通过且同时支持ANALYZE、FACE_DETECT、FACE_LANDMARKS及原图解码器的本机worker")
                  : id.equals("FACE_DETECT")
                  ? "本地CPU人脸候选定位；仅提供近似椭圆参考，不是自动皮肤分割或身份识别"
                      + (available ? "" : "；请启动模型与依赖自检通过的FACE_DETECT本机worker")
                  : id.equals("PARAMETRIC_RESHAPE")
                  ? "原图锚点五官参数与手动身体目标，默认零强度；需要同一worker支持预览、导出与PARAMETRIC_RESHAPE"
                  : id.equals("MASK_AFFINE")
                  ? "专业模式绕原图中心旋转和等比缩放模型蒙版，修边笔画随选区变换；需要支持MASK_AFFINE的本机worker"
                  : id.equals("MASK_TRANSFORM")
                  ? "专业模式整体移动模型蒙版与修边笔画，支持位置归零与历史恢复"
                  : id.equals("MASK_FINE_REFINE")
                  ? "专业模式按原图像素细修模型蒙版，最小1像素半径；需要支持MASK_FINE_REFINE的本机worker"
                  : id.equals("MASK_REFINE")
                  ? "专业模式对模型选区补选或擦除，笔画随草稿保存；需要支持MASK_REFINE的本机worker"
                  : id.equals("OBJECT_REFINE_FINE_HINTS")
                  ? "专业模式可选保留原始分割中的细连接；不补画连接，不填孔，复杂轮廓仍会拒绝"
                      + (available ? "" : "；请启动支持OBJECT_REFINE_FINE_HINTS的本机worker")
                  : id.equals("OBJECT_REFINE_HINTS")
                  ? "本机 GrabCut 显式保留/排除圆形提示；提示仅用于本次贴合，不写入配方"
                      + (available ? "" : "；请启动同时支持ANALYZE、OBJECT_REFINE和OBJECT_REFINE_HINTS的本机worker")
                  : id.equals("OBJECT_REFINE")
                  ? "本机 GrabCut 物体贴合：先粗略圈选，轮廓会收向明显边缘；适合边缘清晰的单一物体，不是SAM语义识别"
                      + (available ? "" : "；请启动支持ANALYZE和OBJECT_REFINE的本机worker")
                  : id.equals("LOCAL_CULLING")
                  ? "本地统计辅助，不含人像表情识别" + (available ? "" : "；请启动支持ANALYZE的本机worker")
                  : available
                  ? id.equals("RAW_DECODE") ? "解码器已登记，相机兼容性仍需实拍样本验收" : null
                  : implemented ? "请启动具有对应解码器的本机worker" : "M1尚未实现",
              "supportedRecipeVersions",
              implemented && !Set.of("LOCAL_CULLING", "FACE_DETECT", "FACE_LANDMARKS", "OBJECT_REFINE", "OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS").contains(id) ? List.of(2) : List.of(),
              "inputLimits",
              Set.of("OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS").contains(id)
                  ? map("minHints", 1, "maxHints", 32, "minRadius", .001, "maxRadius", .05, "maxPoints", 256)
                  : id.equals("FACE_LANDMARKS")
                  ? map("maxFaces", 20, "maxDetectorEdge", 1280, "meshPoints", 478)
                  : id.equals("FACE_DETECT")
                  ? map("maxFaces", 20, "maxDetectorEdge", 1280)
                  : id.equals("OVERLAYS")
                  ? map("maxBatch", 20, "maxPreviewEdge", 1600, "maxOverlays", 16,
                      "maxTextCodePoints", 80, "maxTextLines", 3, "maxIdCodePoints", 100,
                      "fonts", List.of("SYSTEM_SANS"), "shapes", List.of("STAR", "HEART", "CIRCLE", "RING"))
                  : Set.of("LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL").contains(id)
                  ? map("maxBatch", 20, "maxPreviewEdge", 1600, "maxLocalAdjustments", 8, "maxBrushPoints", 8192)
                  : map("maxBatch", 20, "maxPreviewEdge", 1600),
              "executorKinds",
              implemented ? List.of("CPU") : List.of()));
    }
    return response(map("tools", tools, "worker", jobs.workerStatus()), req, 200);
  }

  @GetMapping("/projects")
  Object projects(HttpServletRequest req) {
    return response(catalog.projects(), req, 200);
  }

  @PostMapping("/projects")
  Object createProject(@RequestBody JsonNode body, HttpServletRequest req) {
    return response(catalog.createProject(body), req, 201);
  }

  @PostMapping(value = "/projects/{id}/imports", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  Object imports(
      @PathVariable String id,
      @RequestParam("files") List<MultipartFile> files,
      @RequestParam(required = false) String groupName,
      @RequestHeader(value = "Idempotency-Key", required = false) String key,
      HttpServletRequest req) {
    return response(catalog.imports(id, files, groupName, key), req, 202);
  }

  @GetMapping("/projects/{id}/background-sources")
  Object backgroundSources(@PathVariable String id, HttpServletRequest req) {
    return response(db.read(() -> {
      catalog.requireProject(id);
      var items = db.query("SELECT p.id AS photoId,p.original_blob_id AS blobId,p.display_name AS displayName,(SELECT a.id FROM artifact a JOIN job j ON j.id=a.job_id JOIN file_blob ab ON ab.id=a.blob_id WHERE j.photo_id=p.id AND a.role='THUMBNAIL' AND ab.state='READY' ORDER BY a.created_at DESC LIMIT 1) AS thumbnailArtifactId FROM photo_asset p JOIN file_blob b ON b.id=p.original_blob_id WHERE p.project_id=? AND p.archived_at IS NULL AND p.import_state='READY' AND b.state='READY' AND b.mime_type IN ('image/png','image/jpeg') ORDER BY p.created_at DESC,p.id", id);
      return map("items", items);
    }), req, 200);
  }

  @GetMapping("/projects/{id}/photos")
  Object photos(
      @PathVariable String id, @RequestParam Map<String, String> query, HttpServletRequest req) {
    return response(catalog.photos(id, query), req, 200);
  }

  @GetMapping("/projects/{id}/albums")
  Object albums(@PathVariable String id, HttpServletRequest req) {
    return response(catalog.library.albums(id), req, 200);
  }
  @PostMapping("/projects/{id}/albums")
  Object createAlbum(@PathVariable String id, @RequestBody JsonNode body, HttpServletRequest req) {
    return response(catalog.library.createAlbum(id, body), req, 201);
  }
  @PatchMapping("/projects/{id}/albums/{albumId}")
  Object updateAlbum(@PathVariable String id, @PathVariable String albumId, @RequestBody JsonNode body,
      @RequestHeader(value="If-Match",required=false) String match, HttpServletRequest req) {
    return response(catalog.library.updateAlbum(id, albumId, body, match), req, 200);
  }
  @PostMapping("/projects/{id}/organization-batches")
  Object organizeBatch(@PathVariable String id, @RequestBody JsonNode body, HttpServletRequest req) {
    return response(catalog.library.batch(id, body), req, 200);
  }

  @GetMapping("/photos/{id}")
  Object photo(@PathVariable String id, HttpServletRequest req) {
    Map<String, Object> p = catalog.photo(id);
    return tagged(p, p.get("version"), req, 200);
  }

  @GetMapping("/photos/{id}/revisions")
  Object revisions(@PathVariable String id, HttpServletRequest req) {
    return response(catalog.revisions(id), req, 200);
  }

  @PostMapping("/photos/{id}/revisions")
  Object save(
      @PathVariable String id,
      @RequestBody JsonNode body,
      @RequestHeader(value = "If-Match", required = false) String match,
      HttpServletRequest req) {
    Map<?, ?> data = (Map<?, ?>) catalog.saveRevision(id, body, match);
    return tagged(data, ((Map<?, ?>) data.get("photo")).get("version"), req, 201);
  }

  @PutMapping("/photos/{id}/current-revision")
  Object move(
      @PathVariable String id,
      @RequestBody JsonNode body,
      @RequestHeader(value = "If-Match", required = false) String match,
      HttpServletRequest req) {
    Map<?, ?> data = (Map<?, ?>) catalog.moveRevision(id, body, match);
    return tagged(data, ((Map<?, ?>) data.get("photo")).get("version"), req, 200);
  }

  @PatchMapping("/photos/{id}/organization")
  Object organization(
      @PathVariable String id,
      @RequestBody JsonNode body,
      @RequestHeader(value = "If-Match", required = false) String match,
      HttpServletRequest req) {
    Map<?, ?> data = (Map<?, ?>) catalog.organize(id, body, match);
    return tagged(data, data.get("version"), req, 200);
  }

  @PostMapping("/photos/{id}/previews")
  Object preview(@PathVariable String id, @RequestBody JsonNode body, HttpServletRequest req) {
    return response(catalog.preview(id, body, null, false), req, 202);
  }

  @PostMapping("/photos/{id}/draft-previews")
  Object draft(
      @PathVariable String id,
      @RequestBody JsonNode body,
      @RequestHeader(value = "If-Match", required = false) String match,
      HttpServletRequest req) {
    return response(catalog.preview(id, body, match, true), req, 202);
  }

  @PostMapping("/export-batches")
  Object export(
      @RequestBody JsonNode body,
      @RequestHeader(value = "Idempotency-Key", required = false) String key,
      HttpServletRequest req) {
    return response(catalog.exportBatch(body, key), req, 202);
  }

  @GetMapping("/export-batches/{id}")
  Object batch(@PathVariable String id, HttpServletRequest req) {
    return response(catalog.batch(id), req, 200);
  }

  @GetMapping("/export-batches/{id}/download")
  void downloadBatch(@PathVariable String id, HttpServletResponse response) throws IOException {
    // Prepare and verify on disk before committing HTTP headers or a partial ZIP body.
    try (BatchDownloads.Archive archive = new BatchDownloads(db, store).prepare(id)) {
      response.setContentType("application/zip");
      response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
      response.setHeader(
          HttpHeaders.CONTENT_DISPOSITION,
          ContentDisposition.attachment().filename(archive.filename()).build().toString());
      response.setContentLengthLong(Files.size(archive.file()));
      Files.copy(archive.file(), response.getOutputStream());
    }
  }

  @GetMapping("/jobs/{id}")
  Object job(@PathVariable String id, HttpServletRequest req) {
    return response(jobs.job(id), req, 200);
  }

  @PostMapping("/jobs/{id}/cancel")
  Object cancel(@PathVariable String id, HttpServletRequest req) {
    return response(jobs.cancel(id), req, 200);
  }

  @PostMapping("/jobs/{id}/retry")
  Object retry(@PathVariable String id, HttpServletRequest req) {
    return response(jobs.retry(id), req, 202);
  }

  @GetMapping("/artifacts/{id}/content")
  ResponseEntity<Resource> content(@PathVariable String id) {
    Map<String, Object> a =
        db.required(
            "SELECT b.*,a.role,coalesce(e.output_name,'photo') AS download_name FROM artifact a"
                + " JOIN file_blob b ON b.id=a.blob_id LEFT JOIN export_item e ON e.job_id=a.job_id"
                + " WHERE a.id=?",
            id);
    Path file = ArtifactContent.verifiedPath(db, store, a);
    return ResponseEntity.ok()
        .contentType(MediaType.parseMediaType(s(a, "mime_type")))
        .header(HttpHeaders.CACHE_CONTROL, "private, no-store")
        .header(
            HttpHeaders.CONTENT_DISPOSITION,
            ContentDisposition.builder("EXPORT".equals(a.get("role")) ? "attachment" : "inline")
                .filename(
                    Store.safeName(s(a, "download_name")), java.nio.charset.StandardCharsets.UTF_8)
                .build()
                .toString())
        .body(new FileSystemResource(file));
  }
}

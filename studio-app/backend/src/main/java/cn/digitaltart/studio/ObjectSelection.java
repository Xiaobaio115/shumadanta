package cn.digitaltart.studio;

import static cn.digitaltart.studio.Catalog.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.*;
import org.springframework.stereotype.Service;

/** Rough polygon to local GrabCut object edge; never creates revisions, masks or files. */
@Service
public class ObjectSelection {
  static final String VERSION = "grabcut-object-v1";
  static final String VERSION_V2 = "grabcut-object-v2";
  static final String VERSION_V3 = "grabcut-object-v3";
  static final String VERSION_V4 = "grabcut-object-v4";
  static final String FINE_HINTS_CAPABILITY = "OBJECT_REFINE_FINE_HINTS";
  static final double MIN_SELECTION_AREA = 1e-4;
  static final String CAPABILITY = "OBJECT_REFINE";
  static final String HINTS_CAPABILITY = "OBJECT_REFINE_HINTS";
  static final String JOB_FILTER = "type='ANALYZE' AND json_extract(request_json,'$.analysisVersion')=?";
  static final String[] FIELDS = {"version", "sourceSha256", "width", "height", "points",
      "areaRatio", "iterations", "inputPointCount"};
  static final String[] V2_FIELDS = {"version", "sourceSha256", "width", "height", "points", "holes",
      "areaRatio", "iterations", "inputPointCount"};
  static final String[] V3_FIELDS = {"version", "sourceSha256", "width", "height", "points", "holes",
      "areaRatio", "iterations", "inputPointCount", "inputHintCount"};
  final Database db;
  final Catalog catalog;
  final Jobs jobs;

  public ObjectSelection(Database db, Catalog catalog, Jobs jobs) {
    this.db = db;
    this.catalog = catalog;
    this.jobs = jobs;
  }

  static boolean isVersion(String version) {
    return VERSION.equals(version) || VERSION_V2.equals(version) || usesHints(version);
  }

  static boolean usesHints(String version) {
    return VERSION_V3.equals(version) || VERSION_V4.equals(version);
  }

  static boolean isJob(Map<String, Object> job) {
    return "ANALYZE".equals(job.get("type"))
        && isVersion(Json.read(s(job, "request_json")).path("analysisVersion").asText());
  }

  static JsonNode validateRequest(JsonNode request) {
    // Preserve the historical v1 public envelope; v2/v3/v4 use the analysis envelope directly.
    if (request != null && request.has("analysisVersion")) {
      String version = Json.text(request, "analysisVersion");
      if (!VERSION_V2.equals(version) && !usesHints(version))
        throw ApiException.bad("物体贴合公开analysisVersion请求仅支持v2/v3/v4");
      validateAnalysisRequest(request);
    } else {
      Json.fields(request, "version", "points");
      if (!VERSION.equals(Json.text(request, "version"))) throw ApiException.bad("物体贴合请求版本无效");
      validatePoints(request.path("points"), 3, 256, "points");
    }
    return request;
  }

  /** Internal ANALYZE envelopes use analysisVersion for every supported version. */
  static JsonNode validateAnalysisRequest(JsonNode request) {
    Json.fields(request, "analysisVersion", "points", "hints");
    String version = Json.text(request, "analysisVersion");
    if (!isVersion(version)) throw ApiException.bad("物体贴合分析请求版本无效");
    if (!usesHints(version)) Json.fields(request, "analysisVersion", "points");
    if (!VERSION.equals(version)) PolygonGeometry.normalizeOutline(request.path("points"), "points");
    validatePoints(request.path("points"), 3, 256, "points");
    if (usesHints(version)) normalizeHints(request.path("hints"));
    return request;
  }

  /** Canonical field/numeric representation, preserving hint order and every hint's content. */
  static ArrayNode normalizeHints(JsonNode hints) {
    try {
      if (!hints.isArray() || hints.isEmpty() || hints.size() > 32)
        throw ApiException.bad("hints需要1–32个显式提示");
      ArrayNode normalized = Json.M.createArrayNode();
      for (JsonNode hint : hints) {
        Json.fields(hint, "kind", "x", "y", "radius");
        String kind = Json.text(hint, "kind");
        if (!Set.of("foreground", "background").contains(kind))
          throw ApiException.bad("hint.kind需要foreground或background");
        double x = number(hint.path("x"), 0, 1, "hint.x");
        double y = number(hint.path("y"), 0, 1, "hint.y");
        double radius = number(hint.path("radius"), .001, .05, "hint.radius");
        normalized.add(Json.obj().put("kind", kind).put("x", x == 0 ? 0 : x)
            .put("y", y == 0 ? 0 : y).put("radius", radius));
      }
      return normalized;
    } catch (ApiException invalid) {
      throw new ApiException(400, "INVALID_OBJECT_HINTS", invalid.getMessage());
    }
  }

  static double validatePoints(JsonNode points, int min, int max, String name) {
    if (!points.isArray() || points.size() < min || points.size() > max)
      throw ApiException.bad(name + "顶点数必须为" + min + "-" + max);
    double area = 0;
    double[][] values = new double[points.size()][2];
    int index = 0;
    for (JsonNode point : points) {
      if (!point.isArray() || point.size() != 2) throw ApiException.bad(name + "需要[x,y]");
      double x = number(point.get(0), 0, 1, name + ".x");
      double y = number(point.get(1), 0, 1, name + ".y");
      values[index][0] = x;
      values[index][1] = y;
      index++;
    }
    for (int i = 0; i < values.length; i++) {
      double[] p = values[i], q = values[(i + 1) % values.length];
      area += p[0] * q[1] - q[0] * p[1];
    }
    area = Math.abs(area) / 2;
    if (area < MIN_SELECTION_AREA) throw ApiException.bad(name + "围出的面积过小");
    return area;
  }

  static void requireAvailable(Jobs jobs, Map<String, Object> photo, String version) {
    String capability = VERSION_V4.equals(version) ? FINE_HINTS_CAPABILITY
        : usesHints(version) ? HINTS_CAPABILITY : CAPABILITY;
    if (!jobs.supports(capability, Culling.decoder(photo)))
      throw new ApiException(503, "OBJECT_REFINE_UNAVAILABLE",
          "本机物体贴合worker未在线或不支持" + capability + "及此照片格式；只会使用本机CPU，不会上传照片", true);
  }

  public Object create(String photoId, JsonNode body) {
    validateRequest(body);
    return db.tx(() -> {
      Map<String, Object> photo = catalog.row(photoId);
      FaceDetection.requireSource(db, catalog, photo);
      String version = body.has("analysisVersion") ? body.path("analysisVersion").asText() : VERSION;
      ObjectNode request = Json.obj().put("analysisVersion", version);
      request.set("points", VERSION.equals(version) ? body.get("points")
          : PolygonGeometry.normalizeOutline(body.get("points"), "points"));
      if (usesHints(version)) {
        request.set("hints", normalizeHints(body.path("hints")));
        requireAvailable(jobs, photo, version);
      }
      // Double-clicking the same request must not enqueue duplicate graph cuts.
      // Legacy public bodies use `version`; all queued jobs store `analysisVersion`,
      // so compare the canonical request that is actually enqueued.
      // Cancellation is irreversible; an identical retry needs a fresh job.
      Map<String, Object> current = db.one("SELECT * FROM job WHERE photo_id=? AND " + JOB_FILTER
          + " AND request_json=? AND state IN ('QUEUED','RUNNING','RETRY_WAIT')"
          + " ORDER BY created_at DESC,rowid DESC LIMIT 1", photoId, version, Json.str(request));
      if (current != null) return view(current);
      if (!usesHints(version)) requireAvailable(jobs, photo, version);
      FaceDetection.verifySource(catalog.store, photo);
      String id = catalog.enqueue(s(photo, "project_id"), photoId, null, "ANALYZE", request, 10);
      return view(db.required("SELECT * FROM job WHERE id=?", id));
    });
  }

  public Object get(String photoId, String jobId) {
    return db.read(() -> {
      catalog.row(photoId);
      Map<String, Object> job = db.required("SELECT * FROM job WHERE id=? AND photo_id=? AND type='ANALYZE'"
          + " AND json_extract(request_json,'$.analysisVersion') IN (?,?,?,?)", jobId, photoId, VERSION, VERSION_V2, VERSION_V3, VERSION_V4);
      return view(job);
    });
  }

  Map<String, Object> view(Map<String, Object> job) {
    JsonNode selection = null;
    if ("SUCCEEDED".equals(job.get("state"))) {
      Map<String, Object> attempt = db.required(
          "SELECT metrics_json FROM job_attempt WHERE id=? AND job_id=? AND state='SUCCEEDED'",
          job.get("active_attempt_id"), job.get("id"));
      selection = Json.read(s(attempt, "metrics_json")).path("objectSelection");
    }
    return map("jobId", job.get("id"), "photoId", job.get("photo_id"), "state", job.get("state"),
        "progress", job.get("progress"), "errorCode", job.get("error_code"), "selection", selection);
  }

  static JsonNode validate(JsonNode metrics, Map<String, Object> photo) {
    Json.fields(metrics, "objectSelection", "analysisMs", "decoderVersion", "decodeMs",
        "renderMs", "encodeMs", "totalMs", "peakRssBytes");
    if (!"cpu-m1".equals(Json.text(metrics, "decoderVersion")))
      throw ApiException.bad("物体贴合解码器版本无效");
    number(metrics.path("analysisMs"), 0, Double.MAX_VALUE, "analysisMs");
    JsonNode selection = metrics.path("objectSelection");
    String version = Json.text(selection, "version");
    boolean v3 = usesHints(version);
    boolean withHoles = VERSION_V2.equals(version) || v3;
    String[] fields = v3 ? V3_FIELDS : withHoles ? V2_FIELDS : FIELDS;
    Json.fields(selection, fields);
    if (selection.size() != fields.length || !isVersion(version))
      throw ApiException.bad("物体贴合字段不完整或版本无效");
    if (!Json.text(selection, "sourceSha256").matches("[a-f0-9]{64}")
        || !selection.path("sourceSha256").asText().equals(s(photo, "sha256")))
      throw ApiException.bad("物体贴合原图hash不匹配");
    int width = Json.integer(selection, "width", 0, 1, Integer.MAX_VALUE);
    int height = Json.integer(selection, "height", 0, 1, Integer.MAX_VALUE);
    JsonNode metadata = Json.read(s(photo, "metadata_json"));
    if (width != metadata.path("width").asInt() || height != metadata.path("height").asInt())
      throw ApiException.bad("物体贴合尺寸与归一后的原图不符");
    if (withHoles) {
      PolygonGeometry.normalize(selection.path("points"), selection.path("holes"), "objectSelection");
      if (number(selection.path("areaRatio"), 0, 1, "areaRatio") <= 0)
        throw ApiException.bad("物体贴合areaRatio必须为正");
    } else {
      validatePoints(selection.path("points"), 3, 256, "points");
      number(selection.path("areaRatio"), MIN_SELECTION_AREA, 1, "areaRatio");
    }
    Json.integer(selection, "iterations", 0, 1, 8);
    Json.integer(selection, "inputPointCount", 0, 3, 256);
    if (v3) Json.integer(selection, "inputHintCount", 0, 1, 32);
    return selection;
  }

  /** Bind result schema and provenance to the leased request, not merely to any supported version. */
  static JsonNode validate(JsonNode metrics, Map<String, Object> photo, JsonNode request) {
    validateAnalysisRequest(request);
    JsonNode selection = validate(metrics, photo);
    if (!request.path("analysisVersion").asText().equals(selection.path("version").asText()))
      throw ApiException.bad("物体贴合结果版本与任务请求不匹配");
    if (selection.path("inputPointCount").asInt() != request.path("points").size())
      throw ApiException.bad("物体贴合输入点数与任务请求不匹配");
    if (usesHints(request.path("analysisVersion").asText())
        && selection.path("inputHintCount").asInt() != request.path("hints").size())
      throw ApiException.bad("物体贴合提示数与任务请求不匹配");
    return selection;
  }

  private static double number(JsonNode value, double min, double max, String name) {
    if (!value.isNumber() || !Double.isFinite(value.doubleValue())
        || value.doubleValue() < min || value.doubleValue() > max)
      throw ApiException.bad("物体贴合数值无效: " + name);
    return value.doubleValue();
  }
}

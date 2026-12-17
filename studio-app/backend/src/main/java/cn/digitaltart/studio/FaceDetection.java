package cn.digitaltart.studio;

import static cn.digitaltart.studio.Catalog.*;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.nio.file.*;
import java.util.*;
import org.springframework.stereotype.Service;

/** Offline face candidates; never creates revisions, masks, or analysis table rows. */
@Service
public class FaceDetection {
  static final String VERSION = "yunet-face-v1";
  static final String LANDMARKS_VERSION = "mediapipe-landmarks-v1";
  // Fixed R11 MediaPipe bundle; worker registration requires actual hash/inference self-checks.
  static final String LANDMARKS_MODEL_SHA256 = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff";
  // OpenCV Zoo commit 48b10fa505aeb51fbd127fc60a5c660040e823b7, YuNet 2023mar (232589 bytes).
  static final String MODEL_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4";
  static final String[] FIELDS = {"version", "sourceSha256", "modelSha256", "width", "height",
      "detectorWidth", "detectorHeight", "truncated", "faces"};
  static final String[] FACE_FIELDS = {"id", "x", "y", "width", "height", "confidence", "landmarks"};
  static final String[] LANDMARKS_FIELDS = {"version", "sourceSha256", "modelSha256", "detectorModelSha256",
      "width", "height", "detectorWidth", "detectorHeight", "truncated", "skippedFaces", "faces"};
  static final String[] LANDMARKS_FACE_FIELDS = {"id", "x", "y", "width", "height", "confidence", "landmarks", "mesh"};
  static final String JOB_FILTER = "type='ANALYZE' AND json_extract(request_json,'$.analysisVersion')=?";
  final Database db;
  final Catalog catalog;
  final Jobs jobs;

  public FaceDetection(Database db, Catalog catalog, Jobs jobs) {
    this.db = db;
    this.catalog = catalog;
    this.jobs = jobs;
  }

  static boolean isVersion(String version) {
    return VERSION.equals(version) || LANDMARKS_VERSION.equals(version);
  }

  static boolean isFaceJob(Map<String, Object> job) {
    return "ANALYZE".equals(job.get("type"))
        && isVersion(Json.read(s(job, "request_json")).path("analysisVersion").asText());
  }

  static String validateRequest(JsonNode request) {
    Json.fields(request, "analysisVersion");
    String version = Json.text(request, "analysisVersion");
    if (!isVersion(version)) throw ApiException.bad("人脸检测请求版本无效");
    return version;
  }

  static Map<String, Object> active(Database db, String photoId, String version) {
    return db.one("SELECT * FROM job WHERE photo_id=? AND " + JOB_FILTER
        + " AND state IN ('QUEUED','RUNNING','RETRY_WAIT','CANCEL_REQUESTED') ORDER BY created_at DESC,rowid DESC LIMIT 1",
        photoId, version);
  }

  static void requireAvailable(Jobs jobs, Map<String, Object> photo, String version) {
    String capability = LANDMARKS_VERSION.equals(version) ? "FACE_LANDMARKS" : "FACE_DETECT";
    if (!jobs.supports(capability, Culling.decoder(photo)))
      throw new ApiException(503, capability + "_UNAVAILABLE",
          LANDMARKS_VERSION.equals(version) ? "本地精细五官定位worker未在线或不支持此照片格式，请检查模型和依赖"
              : "本地人脸检测worker未在线或不支持此照片格式，请检查模型和依赖", true);
  }

  static void requireSource(Database db, Catalog catalog, Map<String, Object> photo) {
    catalog.ready(photo);
    Map<String, Object> blob = db.required("SELECT kind,state,width,height FROM file_blob WHERE id=?", photo.get("original_blob_id"));
    if (!"ORIGINAL".equals(blob.get("kind")) || !"READY".equals(blob.get("state")))
      throw new ApiException(409, "SOURCE_UNAVAILABLE", "检测原图当前不可用");
    JsonNode metadata = Json.read(s(photo, "metadata_json"));
    int width = Json.integer(metadata, "width", 0, 1, Integer.MAX_VALUE);
    int height = Json.integer(metadata, "height", 0, 1, Integer.MAX_VALUE);
    if (width == 0 || height == 0 || !Objects.equals(width, blob.get("width"))
        || !Objects.equals(height, blob.get("height")) || !s(photo, "sha256").matches("[a-f0-9]{64}"))
      throw new ApiException(409, "SOURCE_UNAVAILABLE", "检测原图hash或归一化尺寸无效");
  }

  static void verifySource(Store store, Map<String, Object> photo) {
    try {
      Path source = store.resolve(s(photo, "storage_key"));
      if (!Files.isRegularFile(source, LinkOption.NOFOLLOW_LINKS)
          || Files.size(source) != ((Number) photo.get("byte_size")).longValue()
          || !store.hash(source).equals(s(photo, "sha256")))
        throw new ApiException(409, "SOURCE_UNAVAILABLE", "检测原图已改变或不可读取");
    } catch (IOException | ApiException failure) {
      throw new ApiException(409, "SOURCE_UNAVAILABLE", "检测原图已改变或不可读取");
    }
  }

  public Object create(String photoId, JsonNode body) { return create(photoId, body, VERSION); }

  public Object createLandmarks(String photoId, JsonNode body) { return create(photoId, body, LANDMARKS_VERSION); }

  private Object create(String photoId, JsonNode body, String version) {
    Json.fields(body);
    return db.tx(() -> {
      Map<String, Object> photo = catalog.row(photoId);
      requireSource(db, catalog, photo);
      // Existing work remains pollable even if its worker has just disconnected.
      Map<String, Object> current = active(db, photoId, version);
      if (current != null) return view(current);
      requireAvailable(jobs, photo, version);
      verifySource(catalog.store, photo);
      String id = catalog.enqueue(s(photo, "project_id"), photoId, null, "ANALYZE",
          Json.obj().put("analysisVersion", version), 0);
      return view(db.required("SELECT * FROM job WHERE id=?", id));
    });
  }

  public Object get(String photoId, String jobId) { return get(photoId, jobId, VERSION); }

  public Object getLandmarks(String photoId, String jobId) { return get(photoId, jobId, LANDMARKS_VERSION); }

  private Object get(String photoId, String jobId, String version) {
    return db.read(() -> {
      catalog.row(photoId);
      return view(db.required("SELECT * FROM job WHERE id=? AND photo_id=? AND " + JOB_FILTER, jobId, photoId, version));
    });
  }

  public Object latest(String photoId) { return latest(photoId, VERSION); }

  public Object latestLandmarks(String photoId) { return latest(photoId, LANDMARKS_VERSION); }

  private Object latest(String photoId, String version) {
    return db.read(() -> {
      catalog.row(photoId);
      return view(db.required("SELECT * FROM job WHERE photo_id=? AND " + JOB_FILTER
          + " ORDER BY created_at DESC,rowid DESC LIMIT 1", photoId, version));
    });
  }

  Map<String, Object> view(Map<String, Object> job) {
    JsonNode detection = null;
    if ("SUCCEEDED".equals(job.get("state"))) {
      Map<String, Object> attempt = db.required("SELECT metrics_json FROM job_attempt WHERE id=? AND job_id=? AND state='SUCCEEDED'",
          job.get("active_attempt_id"), job.get("id"));
      detection = Json.read(s(attempt, "metrics_json")).path("faceDetection");
    }
    return map("jobId", job.get("id"), "photoId", job.get("photo_id"), "state", job.get("state"),
        "progress", job.get("progress"), "errorCode", job.get("error_code"), "detection", detection);
  }

  static JsonNode validate(JsonNode metrics, Map<String, Object> photo) { return validate(metrics, photo, VERSION); }

  static JsonNode validate(JsonNode metrics, Map<String, Object> photo, String expectedVersion) {
    if (!isVersion(expectedVersion)) throw ApiException.bad("人脸检测请求版本无效");
    boolean mesh = LANDMARKS_VERSION.equals(expectedVersion);
    Json.fields(metrics, "faceDetection", "analysisMs", "decoderVersion", "decodeMs", "renderMs", "encodeMs", "totalMs", "peakRssBytes");
    if (!"cpu-m1".equals(Json.text(metrics, "decoderVersion"))) throw ApiException.bad("人脸检测解码器版本无效");
    number(metrics.path("analysisMs"), 0, Double.MAX_VALUE, "analysisMs");
    for (String timing : List.of("decodeMs", "renderMs", "encodeMs", "totalMs"))
      if (metrics.has(timing)) number(metrics.get(timing), 0, Double.MAX_VALUE, timing);
    if (metrics.has("peakRssBytes")) {
      JsonNode peak = metrics.get("peakRssBytes");
      if (!peak.isIntegralNumber() || !peak.canConvertToLong() || peak.longValue() < 0 || peak.longValue() > 8L * 1024 * 1024 * 1024)
        throw ApiException.bad("peakRssBytes必须为0..8589934592的整数");
    }
    JsonNode detection = metrics.path("faceDetection");
    String[] fields = mesh ? LANDMARKS_FIELDS : FIELDS;
    Json.fields(detection, fields);
    if (detection.size() != fields.length || !expectedVersion.equals(Json.text(detection, "version")))
      throw ApiException.bad("人脸检测字段不完整或版本无效");
    if (!Json.text(detection, "sourceSha256").matches("[a-f0-9]{64}")
        || !detection.path("sourceSha256").asText().equals(s(photo, "sha256")))
      throw ApiException.bad("人脸检测原图hash不匹配");
    if (!(mesh ? LANDMARKS_MODEL_SHA256 : MODEL_SHA256).equals(Json.text(detection, "modelSha256")))
      throw ApiException.bad("人脸检测模型hash不匹配");
    if (mesh && !MODEL_SHA256.equals(Json.text(detection, "detectorModelSha256")))
      throw ApiException.bad("人脸候选检测模型hash不匹配");
    int width = Json.integer(detection, "width", 0, 1, Integer.MAX_VALUE);
    int height = Json.integer(detection, "height", 0, 1, Integer.MAX_VALUE);
    int dw = Json.integer(detection, "detectorWidth", 0, 1, 1280);
    int dh = Json.integer(detection, "detectorHeight", 0, 1, 1280);
    JsonNode metadata = Json.read(s(photo, "metadata_json"));
    // Import metadata is already EXIF-normalized; do not rotate its dimensions again.
    if (width != metadata.path("width").asInt() || height != metadata.path("height").asInt() || dw > width || dh > height)
      throw ApiException.bad("人脸检测尺寸与归一后的原图不符");
    // R11 reports the first YuNet scale (integer floor, no upscaling); preserve R8 acceptance.
    if (mesh) {
      long edge = Math.max(width, height);
      int expectedWidth = edge > 1280 ? (int) Math.max(1, width * 1280L / edge) : width;
      int expectedHeight = edge > 1280 ? (int) Math.max(1, height * 1280L / edge) : height;
      if (dw != expectedWidth || dh != expectedHeight) throw ApiException.bad("人脸检测首尺度尺寸无效");
    }
    boolean truncated = Json.bool(detection, "truncated", false);
    int skipped = mesh ? Json.integer(detection, "skippedFaces", 0, 0, 20) : 0;
    JsonNode faces = detection.path("faces");
    if (!faces.isArray() || faces.size() + skipped > 20 || (truncated && faces.size() + skipped != 20))
      throw ApiException.bad("人脸候选数量或截断标记无效");
    double previousConfidence = 1;
    int ordinal = 0;
    for (JsonNode face : faces) {
      String[] faceFields = mesh ? LANDMARKS_FACE_FIELDS : FACE_FIELDS;
      if (mesh && face.has("expression")) {
        faceFields = Arrays.copyOf(faceFields, faceFields.length + 1);
        faceFields[faceFields.length - 1] = "expression";
        validateExpression(face.get("expression"));
      }
      Json.fields(face, faceFields);
      if (face.size() != faceFields.length || !("face-" + ++ordinal).equals(Json.text(face, "id")))
        throw ApiException.bad("人脸候选字段或编号无效");
      double x = number(face.path("x"), 0, 1, "x"), y = number(face.path("y"), 0, 1, "y");
      double fw = number(face.path("width"), 0, 1, "width"), fh = number(face.path("height"), 0, 1, "height");
      if (fw <= 0 || fh <= 0 || x + fw > 1 || y + fh > 1) throw ApiException.bad("人脸候选矩形超出原图");
      double confidence = number(face.path("confidence"), .85, 1, "confidence");
      if (confidence > previousConfidence) throw ApiException.bad("人脸候选必须按置信度降序");
      previousConfidence = confidence;
      points(face.path("landmarks"), 5, "landmarks");
      if (mesh) points(face.path("mesh"), 478, "mesh");
    }
    return detection;
  }

  static void validateExpression(JsonNode value) {
    Json.fields(value, "version", "scores");
    if (value.size() != 2 || !"mediapipe-expression-v1".equals(Json.text(value, "version")))
      throw ApiException.bad("表情信号版本或字段无效");
    String[] names = {"eyeBlinkLeft", "eyeBlinkRight", "eyeWideLeft", "eyeWideRight", "mouthSmileLeft", "mouthSmileRight", "jawOpen"};
    JsonNode scores = value.path("scores");
    Json.fields(scores, names);
    if (scores.size() != names.length) throw ApiException.bad("表情信号字段不完整");
    for (String name : names) number(scores.path(name), 0, 1, name);
  }

  private static void points(JsonNode points, int count, String name) {
    if (!points.isArray() || points.size() != count) throw ApiException.bad(name + "点数必须恰好为" + count);
    for (JsonNode point : points) {
      if (!point.isArray() || point.size() != 2) throw ApiException.bad(name + "需要[x,y]");
      number(point.get(0), 0, 1, name + ".x");
      number(point.get(1), 0, 1, name + ".y");
    }
  }

  private static double number(JsonNode value, double min, double max, String name) {
    if (!value.isNumber() || !Double.isFinite(value.doubleValue()) || value.doubleValue() < min || value.doubleValue() > max)
      throw ApiException.bad("人脸检测数值无效: " + name);
    return value.doubleValue();
  }
}

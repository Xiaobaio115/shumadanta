package cn.digitaltart.studio;

import static cn.digitaltart.studio.Catalog.*;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.io.*;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import cn.digitaltart.studio.WorkerRegistry.Worker;
import javax.imageio.*;
import javax.imageio.stream.*;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

@Service
public class Jobs {
  final Database db;
  final Catalog catalog;
  final Store store;
  final Recipe recipes;

  final Map<String, Worker> workers;
  private int previewStreak = 0;

  public Jobs(Database db, Catalog catalog, Store store, Recipe recipes) {
    this.db = db;
    this.catalog = catalog;
    this.store = store;
    this.recipes = recipes;
    this.workers = catalog.workerRegistry.workers;
    StorageRecovery.reconcile(db, store);
    db.tx(
        () -> {
          recover(true);
          return null;
        });
  }

  public Map<String, Object> job(String id) {
    return db.read(() -> view(db.required("SELECT * FROM job WHERE id=?", id)));
  }

  Map<String, Object> view(Map<String, Object> j) {
    JsonNode request = Json.read(s(j, "request_json"));
    Map<String, Object> result = map(
        "id",
        j.get("id"),
        "type",
        j.get("type"),
        "state",
        j.get("state"),
        "photoId",
        j.get("photo_id"),
        "revisionId",
        j.get("revision_id"),
        "progress",
        j.get("progress"),
        "stage",
        j.get("stage"),
        "errorCode",
        j.get("error_code"),
        "errorDetails",
        j.get("error_detail_json") == null ? null : Json.read(s(j, "error_detail_json")),
        "request",
        request,
        "artifacts",
        catalog.artifacts(s(j, "id")),
        "createdAt",
        j.get("created_at"),
        "updatedAt",
        j.get("updated_at"));
    if (request.has("detailRegion") && "PREVIEW".equals(j.get("type"))
        && "SUCCEEDED".equals(j.get("state"))) {
      // Expose only the validated crop, never heartbeat metrics or the completion hash.
      Map<String, Object> attempt = db.required(
          "SELECT metrics_json FROM job_attempt WHERE id=? AND job_id=? AND state='SUCCEEDED'",
          j.get("active_attempt_id"), j.get("id"));
      JsonNode region = Json.read(s(attempt, "metrics_json")).get("detailRegion");
      result.put("metrics", map("detailRegion", region));
    }
    return result;
  }

  public Object register(JsonNode body) {
    Json.fields(body, "workerId", "capabilities", "runtime", "decoders");
    String id = Json.text(body, "workerId");
    if (id.length() > 100) throw ApiException.bad("workerId过长");
    JsonNode c = body.path("capabilities");
    if (!c.isArray() || c.isEmpty()) throw ApiException.bad("capabilities不能为空");
    Set<String> caps = new HashSet<>();
    for (JsonNode n : c) {
      if (!n.isTextual() || !Set.of("INGEST", "PREVIEW", "EXPORT", "ANALYZE", "FACE_DETECT", "FACE_LANDMARKS", "FACE_PROTECTION", "SKIN_RANGE", "SHARED_FACE_PROTECTION", "SUPER_RESOLUTION", "SUBJECT_SEGMENT", "OBJECT_REFINE", "OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS", "MASK_REFINE", "MASK_TRANSFORM", "MASK_AFFINE", "MASK_FINE_REFINE", "PARAMETRIC_RESHAPE", "ADVANCED_COLOR", "IMAGE_BACKGROUND", "COLOR_DENOISE_V1", "CLARITY_PROTECTED_V1").contains(n.asText()))
        throw ApiException.bad("worker能力无效");
      caps.add(n.asText());
    }
    if (caps.contains("FACE_DETECT") && !caps.contains("ANALYZE"))
      throw ApiException.bad("FACE_DETECT必须同时声明ANALYZE能力");
    if (caps.contains("FACE_LANDMARKS") && !caps.containsAll(Set.of("ANALYZE", "FACE_DETECT")))
      throw ApiException.bad("FACE_LANDMARKS必须同时声明ANALYZE和FACE_DETECT能力");
    if (caps.contains("SUBJECT_SEGMENT")
        && !caps.containsAll(Set.of("PREVIEW", "EXPORT")))
      throw ApiException.bad("SUBJECT_SEGMENT必须同时声明PREVIEW和EXPORT能力");
    if (caps.contains("MASK_REFINE") && !caps.containsAll(Set.of("SUBJECT_SEGMENT", "PREVIEW", "EXPORT")))
      throw ApiException.bad("MASK_REFINE必须同时声明SUBJECT_SEGMENT、PREVIEW和EXPORT能力");
    if (caps.contains("IMAGE_BACKGROUND") && !caps.containsAll(Set.of("PREVIEW", "EXPORT")))
      throw ApiException.bad("IMAGE_BACKGROUND必须同时声明PREVIEW和EXPORT能力");
    if (caps.contains("CLARITY_PROTECTED_V1") && !caps.containsAll(Set.of("PREVIEW", "EXPORT")))
      throw ApiException.bad("CLARITY_PROTECTED_V1必须同时声明PREVIEW和EXPORT能力");
    if (caps.contains("COLOR_DENOISE_V1") && !caps.containsAll(Set.of("PREVIEW", "EXPORT")))
      throw ApiException.bad("COLOR_DENOISE_V1必须同时声明PREVIEW和EXPORT能力");
    if (caps.contains("ADVANCED_COLOR") && !caps.containsAll(Set.of("PREVIEW", "EXPORT")))
      throw ApiException.bad("ADVANCED_COLOR必须同时声明PREVIEW和EXPORT能力");
    if (caps.contains("PARAMETRIC_RESHAPE") && !caps.containsAll(Set.of("PREVIEW", "EXPORT")))
      throw ApiException.bad("PARAMETRIC_RESHAPE必须同时声明PREVIEW和EXPORT能力");
    if (caps.contains("MASK_AFFINE") && !caps.containsAll(Set.of("MASK_TRANSFORM", "MASK_REFINE", "SUBJECT_SEGMENT", "PREVIEW", "EXPORT")))
      throw ApiException.bad("MASK_AFFINE必须同时声明MASK_TRANSFORM、MASK_REFINE、SUBJECT_SEGMENT、PREVIEW和EXPORT能力");
    if (caps.contains("MASK_FINE_REFINE") && !caps.containsAll(Set.of("MASK_REFINE", "SUBJECT_SEGMENT", "PREVIEW", "EXPORT")))
      throw ApiException.bad("MASK_FINE_REFINE必须同时声明MASK_REFINE、SUBJECT_SEGMENT、PREVIEW和EXPORT能力");
    if (caps.contains("MASK_TRANSFORM") && !caps.containsAll(Set.of("MASK_REFINE", "SUBJECT_SEGMENT", "PREVIEW", "EXPORT")))
      throw ApiException.bad("MASK_TRANSFORM必须同时声明MASK_REFINE、SUBJECT_SEGMENT、PREVIEW和EXPORT能力");
    if (caps.contains("SUPER_RESOLUTION") && !caps.containsAll(Set.of("PREVIEW", "EXPORT")))
      throw ApiException.bad("SUPER_RESOLUTION必须同时声明PREVIEW和EXPORT能力");
    if (caps.contains("SHARED_FACE_PROTECTION") && !caps.containsAll(Set.of("FACE_PROTECTION", "PREVIEW", "EXPORT")))
      throw ApiException.bad("SHARED_FACE_PROTECTION必须同时声明FACE_PROTECTION、PREVIEW和EXPORT能力");
    if (caps.contains("OBJECT_REFINE_FINE_HINTS") && !caps.containsAll(Set.of("ANALYZE", "OBJECT_REFINE", "OBJECT_REFINE_HINTS")))
      throw ApiException.bad("OBJECT_REFINE_FINE_HINTS必须同时声明ANALYZE、OBJECT_REFINE和OBJECT_REFINE_HINTS能力");
    if (caps.contains("OBJECT_REFINE_HINTS") && !caps.containsAll(Set.of("ANALYZE", "OBJECT_REFINE")))
      throw ApiException.bad("OBJECT_REFINE_HINTS必须同时声明ANALYZE和OBJECT_REFINE能力");
    if (caps.contains("OBJECT_REFINE") && !caps.contains("ANALYZE"))
      throw ApiException.bad("OBJECT_REFINE必须同时声明ANALYZE能力");
    JsonNode decoders =
        body.has("decoders")
            ? body.get("decoders")
            : Json.M.createArrayNode().add("JPEG").add("PNG");
    if (!decoders.isArray()) throw ApiException.bad("decoders需要数组");
    for (JsonNode n : decoders)
      if (!Set.of("JPEG", "PNG", "RAW").contains(n.asText())) throw ApiException.bad("decoder无效");
    workers.put(id, new Worker(caps, body.path("runtime"), decoders, Instant.now()));
    return map("workerId", id, "heartbeatSeconds", 5, "leaseSeconds", 30, "maxConcurrency", 1);
  }

  public boolean online() {
    return workers.values().stream().anyMatch(w -> w.seen().isAfter(Instant.now().minusSeconds(35)));
  }

  public boolean supports(String capability, String decoder) {
    return catalog.workerRegistry.supports(capability, decoder);
  }

  public Object workerStatus() {
    return map(
        "online",
        online(),
        "workers",
        workers.entrySet().stream()
            .filter(e -> e.getValue().seen().isAfter(Instant.now().minusSeconds(35)))
            .map(
                e ->
                    map(
                        "workerId",
                        e.getKey(),
                        "capabilities",
                        e.getValue().capabilities(),
                        "decoders",
                        e.getValue().decoders(),
                        "runtime",
                        e.getValue().runtime()))
            .toList());
  }

  void touch(String worker) {
    Worker w = workers.get(worker);
    if (w != null)
      workers.put(worker, new Worker(w.capabilities(), w.runtime(), w.decoders(), Instant.now()));
  }

  public Object claim(JsonNode body) {
    Json.fields(body, "workerId");
    String worker = Json.text(body, "workerId");
    Worker w = workers.get(worker);
    if (w == null) throw new ApiException(409, "WORKER_NOT_REGISTERED", "请先登记worker");
    touch(worker);
    return db.tx(
        () -> {
          recover(false);
          if (db.one("SELECT id FROM job WHERE state IN ('RUNNING','CANCEL_REQUESTED') LIMIT 1")
              != null) return null;
          List<Map<String, Object>> queue =
              db.query(
                  "SELECT * FROM job WHERE state IN ('QUEUED','RETRY_WAIT') AND (not_before IS NULL"
                      + " OR not_before<=?) ORDER BY priority DESC,created_at,id",
                  now());
          Map<String, Object> selected = null;
          for (Map<String, Object> candidate : queue) {
            String type = s(candidate, "type");
            if (!w.capabilities().contains(type)) continue;
            if (Set.of("PREVIEW", "EXPORT").contains(type)) {
              JsonNode recipe = Json.read(s(candidate, "request_json")).path("recipe");
              Map<String, Object> background;
              try { background = ImageBackground.input(catalog, s(candidate, "project_id"), recipe); }
              catch (ApiException invalid) {
                finishFailure(candidate, invalid.code, false);
                db.execute("UPDATE job SET error_detail_json=? WHERE id=?", Json.str(map("message", invalid.getMessage())), s(candidate, "id"));
                continue;
              }
              if ((ImageBackground.required(recipe) || Recipe.requiresProtectedClarity(recipe) || Recipe.requiresColorDenoise(recipe) || recipe.has("advancedColor") || Recipe.requiresParametricReshape(recipe) || Recipe.requiresSharedFaceProtection(recipe) || Recipe.requiresFaceProtection(recipe) || Recipe.requiresSkinRange(recipe)
                  || Recipe.requiresSuperResolution(recipe) || Recipe.requiresSubjectSegment(recipe)
                  || Recipe.requiresMaskRefine(recipe) || Recipe.requiresMaskTransform(recipe))
                  && !catalog.workerRegistry.acceptsRender(w, type, Culling.decoder(catalog.row(s(candidate, "photo_id"))), recipe, ImageBackground.decoder(background)))
                continue;
            }
            if ("ANALYZE".equals(candidate.get("type"))) {
              JsonNode request = Json.read(s(candidate, "request_json"));
              String version = request.path("analysisVersion").asText();
              String decoder = Culling.decoder(catalog.row(s(candidate, "photo_id")));
              if (FaceDetection.isVersion(version)) {
                if (!catalog.workerRegistry.acceptsFace(w, version, decoder)) continue;
                FaceDetection.validateRequest(request);
              } else if (ObjectSelection.isVersion(version)) {
                if (!catalog.workerRegistry.acceptsObject(w, version, decoder)) continue;
                ObjectSelection.validateAnalysisRequest(request);
              } else if (!CullingAnalysis.VERSION.equals(version)) continue;
              if (!catalog.workerRegistry.decodes(w, decoder)) continue;
            }
            if (selected == null) selected = candidate;
            if (previewStreak >= 5 && !"PREVIEW".equals(candidate.get("type"))) {
              selected = candidate;
              break;
            }
          }
          if (selected == null) return null;
          Map<String, Object> j = selected;
          String id = s(j, "id"),
              attempt = Json.id(),
              token = Json.id(),
              time = now(),
              deadline = Instant.now().plusSeconds(30).toString();
          int no = num(db.one("SELECT count(*)+1 AS n FROM job_attempt WHERE job_id=?", id), "n");
          db.execute(
              "INSERT INTO"
                  + " job_attempt(id,job_id,attempt_no,lease_token,worker_id,state,started_at,heartbeat_at)"
                  + " VALUES(?,?,?,?,?,'RUNNING',?,?)",
              attempt,
              id,
              no,
              token,
              worker,
              time,
              time);
          db.execute(
              "UPDATE job SET"
                  + " state='RUNNING',active_attempt_id=?,lease_until=?,stage='STARTING',progress=0,error_code=NULL,error_detail_json=NULL,updated_at=?"
                  + " WHERE id=?",
              attempt,
              deadline,
              time,
              id);
          if ("PREVIEW".equals(j.get("type"))) previewStreak++;
          else previewStreak = 0;
          Map<String, Object> p = catalog.row(s(j, "photo_id"));
          String prefix = "tmp/" + id + "/" + attempt + "/";
          store.prepare(prefix + "output.png");
          return map(
              "job",
              map(
                  "id",
                  id,
                  "type",
                  j.get("type"),
                  "photoId",
                  j.get("photo_id"),
                  "revisionId",
                  j.get("revision_id"),
                  "request",
                  Json.read(s(j, "request_json"))),
              "attemptId",
              attempt,
              "leaseToken",
              token,
              "deadline",
              deadline,
              "input",
              map(
                  "storageKey",
                  p.get("storage_key"),
                  "sha256",
                  p.get("sha256"),
                  "size",
                  p.get("byte_size"),
                  "mime",
                  p.get("mime_type"),
                  "displayName",
                  p.get("display_name")),
              "backgroundInput",
              ImageBackground.input(catalog, s(j, "project_id"), Json.read(s(j, "request_json")).path("recipe")),
              "outputPrefix",
              prefix);
        });
  }

  Map<String, Object> lease(String id, JsonNode body, boolean allowCancel) {
    Map<String, Object> j = db.required("SELECT * FROM job WHERE id=?", id);
    String attempt = Json.text(body, "attemptId"), token = Json.text(body, "leaseToken");
    Map<String, Object> a =
        db.one(
            "SELECT * FROM job_attempt WHERE id=? AND job_id=? AND lease_token=?",
            attempt,
            id,
            token);
    if (a == null
        || !attempt.equals(j.get("active_attempt_id"))
        || !("RUNNING".equals(j.get("state")) || "CANCEL_REQUESTED".equals(j.get("state")))
        || !"RUNNING".equals(a.get("state"))
        || !Instant.parse(s(j, "lease_until")).isAfter(Instant.now()))
      throw new ApiException(409, "STALE_ATTEMPT", "任务租约已过期或已被替代");
    if (!allowCancel && "CANCEL_REQUESTED".equals(j.get("state")))
      throw new ApiException(409, "CANCEL_REQUESTED", "取消已生效，不能再提交产物");
    touch(s(a, "worker_id"));
    return j;
  }

  public Object heartbeat(String id, JsonNode body) {
    Json.fields(body, "attemptId", "leaseToken", "stage", "progress", "metrics");
    String stage = Json.text(body, "stage");
    if (stage.length() > 100) throw ApiException.bad("stage过长");
    JsonNode p = body.path("progress");
    if (!p.isNumber()
        || !Double.isFinite(p.doubleValue())
        || p.doubleValue() < 0
        || p.doubleValue() > 1) throw ApiException.bad("progress范围0..1");
    return db.tx(
        () -> {
          Map<String, Object> j = lease(id, body, true);
          String deadline = Instant.now().plusSeconds(30).toString();
          db.execute(
              "UPDATE job SET lease_until=?,stage=?,progress=?,updated_at=? WHERE id=?",
              deadline,
              stage,
              p.doubleValue(),
              now(),
              id);
          db.execute(
              "UPDATE job_attempt SET heartbeat_at=?,metrics_json=? WHERE id=?",
              now(),
              Json.str(body.path("metrics").isMissingNode() ? Json.obj() : body.get("metrics")),
              body.path("attemptId").asText());
          return map(
              "cancelRequested", "CANCEL_REQUESTED".equals(j.get("state")), "deadline", deadline);
        });
  }

  public Object cancel(String id) {
    return db.tx(
        () -> {
          Map<String, Object> j = db.required("SELECT * FROM job WHERE id=?", id);
          String state = s(j, "state");
          if (state.equals("RUNNING")) {
            db.execute(
                "UPDATE job SET state='CANCEL_REQUESTED',updated_at=? WHERE id=?", now(), id);
          } else if (Set.of("QUEUED", "RETRY_WAIT").contains(state)) {
            db.execute(
                "UPDATE job SET state='CANCELLED',stage='CANCELLED',updated_at=? WHERE id=?",
                now(),
                id);
            ingestFailed(j);
          }
          return job(id);
        });
  }

  public Object cancelled(String id, JsonNode body) {
    Json.fields(body, "attemptId", "leaseToken");
    return db.tx(
        () -> {
          Map<String, Object> j = lease(id, body, true);
          if (!"CANCEL_REQUESTED".equals(j.get("state")))
            throw new ApiException(409, "CANCEL_NOT_REQUESTED", "任务尚未请求取消");
          db.execute(
              "UPDATE job_attempt SET state='CANCELLED',finished_at=? WHERE id=?",
              now(),
              j.get("active_attempt_id"));
          db.execute(
              "UPDATE job SET state='CANCELLED',stage='CANCELLED',lease_until=NULL,updated_at=?"
                  + " WHERE id=?",
              now(),
              id);
          ingestFailed(j);
          return job(id);
        });
  }

  public Object fail(String id, JsonNode body) {
    Json.fields(body, "attemptId", "leaseToken", "errorCode", "retryable", "metrics");
    String code = Json.text(body, "errorCode");
    if (!code.matches("[A-Z0-9_]{1,80}")) throw ApiException.bad("errorCode必须为大写错误码");
    boolean retryable = Json.bool(body, "retryable", false);
    return db.tx(
        () -> {
          Map<String, Object> j = lease(id, body, true);
          if ("CANCEL_REQUESTED".equals(j.get("state"))) {
            db.execute(
                "UPDATE job_attempt SET state='CANCELLED',finished_at=? WHERE id=?",
                now(),
                j.get("active_attempt_id"));
            db.execute(
                "UPDATE job SET state='CANCELLED',stage='CANCELLED',lease_until=NULL,updated_at=?"
                    + " WHERE id=?",
                now(),
                id);
            ingestFailed(j);
            return job(id);
          }
          db.execute(
              "UPDATE job_attempt SET state='FAILED',finished_at=?,error_code=?,metrics_json=?"
                  + " WHERE id=?",
              now(),
              code,
              Json.str(body.has("metrics") ? body.get("metrics") : Json.obj()),
              j.get("active_attempt_id"));
          finishFailure(j, code, retryable);
          return job(id);
        });
  }

  JsonNode credentials(JsonNode body) {
    return Json.obj()
        .put("attemptId", body.path("attemptId").asText())
        .put("leaseToken", body.path("leaseToken").asText());
  }

  void finishFailure(Map<String, Object> j, String code, boolean retryable) {
    int attempts =
        num(db.one("SELECT count(*) AS n FROM job_attempt WHERE job_id=?", j.get("id")), "n");
    boolean retry = retryable && attempts < num(j, "max_attempts");
    db.execute(
        "UPDATE job SET"
            + " state=?,stage=?,active_attempt_id=NULL,lease_until=NULL,not_before=?,error_code=?,updated_at=?"
            + " WHERE id=?",
        retry ? "RETRY_WAIT" : "FAILED",
        retry ? "RETRY_WAIT" : "FAILED",
        retry ? Instant.now().plusSeconds(attempts == 1 ? 2 : 10).toString() : null,
        code,
        now(),
        j.get("id"));
    if (!retry) ingestFailed(j);
  }

  void ingestFailed(Map<String, Object> j) {
    if ("INGEST".equals(j.get("type")))
      db.execute(
          "UPDATE photo_asset SET import_state='FAILED' WHERE id=? AND current_revision_id IS NULL",
          j.get("photo_id"));
  }

  void recover(boolean restart) {
    String sql =
        "SELECT * FROM job WHERE state IN ('RUNNING','CANCEL_REQUESTED')"
            + (restart ? "" : " AND lease_until<=?");
    for (Map<String, Object> j : db.query(sql, restart ? new Object[] {} : new Object[] {now()})) {
      boolean cancel = "CANCEL_REQUESTED".equals(j.get("state"));
      db.execute(
          "UPDATE job_attempt SET state=?,finished_at=?,error_code=? WHERE id=?",
          cancel ? "CANCELLED" : "EXPIRED",
          now(),
          restart ? "SERVER_RESTART" : "LEASE_EXPIRED",
          j.get("active_attempt_id"));
      if (cancel) {
        db.execute(
            "UPDATE job SET state='CANCELLED',stage='CANCELLED',lease_until=NULL,updated_at=? WHERE"
                + " id=?",
            now(),
            j.get("id"));
        ingestFailed(j);
      } else finishFailure(j, restart ? "SERVER_RESTART" : "LEASE_EXPIRED", true);
    }
  }

  @Scheduled(fixedDelay = 3000)
  public void recoverExpired() {
    db.tx(
        () -> {
          recover(false);
          return null;
        });
  }

  public Object retry(String id) {
    return db.tx(
        () -> {
          Map<String, Object> j = db.required("SELECT * FROM job WHERE id=?", id);
          if (!Set.of("FAILED", "CANCELLED").contains(s(j, "state")))
            throw new ApiException(409, "RETRY_NOT_ALLOWED", "仅失败或取消的任务可重试");
          if (FaceDetection.isFaceJob(j)) return retryFaceDetection(j);
          ObjectNode request = (ObjectNode) Json.read(s(j, "request_json"));
          if (!"ANALYZE".equals(j.get("type"))) request.put("retryOf", id);
          String next =
              catalog.enqueue(
                  s(j, "project_id"),
                  s(j, "photo_id"),
                  s(j, "revision_id"),
                  s(j, "type"),
                  request,
                  num(j, "priority"));
          if ("ANALYZE".equals(j.get("type"))) {
            if (db.execute("UPDATE culling_run_item SET job_id=?,analysis_id=NULL WHERE job_id=? AND analysis_id IS NULL", next, id) != 1)
              throw new ApiException(409, "ALREADY_RETRIED", "选片项已重试，请查看当前任务");
          }
          if ("EXPORT".equals(j.get("type"))) {
            if (db.execute("UPDATE export_item SET job_id=? WHERE job_id=?", next, id) == 0)
              throw new ApiException(409, "ALREADY_RETRIED", "导出项已重试，请查看当前任务");
          }
          if ("INGEST".equals(j.get("type"))) {
            Map<String, Object> p = catalog.row(s(j, "photo_id"));
            if (p.get("current_revision_id") != null)
              throw new ApiException(409, "ALREADY_INGESTED", "照片已导入完成");
            if (db.one(
                    "SELECT id FROM job WHERE photo_id=? AND type='INGEST' AND state IN"
                        + " ('QUEUED','RUNNING','RETRY_WAIT','CANCEL_REQUESTED') AND id<>?",
                    j.get("photo_id"),
                    next)
                != null) throw new ApiException(409, "ALREADY_RETRIED", "照片已有导入任务");
            db.execute(
                "UPDATE photo_asset SET import_state='PENDING' WHERE id=?", j.get("photo_id"));
          }
          return job(next);
        });
  }

  Object retryFaceDetection(Map<String, Object> job) {
    String id = s(job, "id"), photoId = s(job, "photo_id");
    JsonNode request = Json.read(s(job, "request_json"));
    String version = FaceDetection.validateRequest(request);
    String retryKey = "face-retry:" + id;
    // Keep the strict worker request unchanged; the existing unique key records retry lineage.
    if (db.one("SELECT id FROM job WHERE idempotency_key=?", retryKey) != null
        || FaceDetection.active(db, photoId, version) != null)
      throw new ApiException(409, "ALREADY_RETRIED", "照片已有重试或活动人脸检测任务");
    Map<String, Object> photo = catalog.row(photoId);
    FaceDetection.requireSource(db, catalog, photo);
    FaceDetection.requireAvailable(this, photo, version);
    FaceDetection.verifySource(store, photo);
    String next = catalog.enqueue(s(photo, "project_id"), photoId, null, "ANALYZE", request, num(job, "priority"));
    db.execute("UPDATE job SET idempotency_key=? WHERE id=?", retryKey, next);
    return job(next);
  }

  record Output(
      String role, String key, String hash, long size, String mime, int width, int height) {}

  String completeHash(JsonNode body) {
    return Json.hash(Json.canonical(body.path("outputs")) + Json.canonical(body.path("metrics")));
  }

  Map<String, Object> alreadyComplete(String id, JsonNode body) {
    Map<String, Object> j = db.required("SELECT * FROM job WHERE id=?", id);
    if (!"SUCCEEDED".equals(j.get("state"))) return null;
    Map<String, Object> a =
        db.one(
            "SELECT * FROM job_attempt WHERE id=? AND job_id=? AND lease_token=?",
            Json.text(body, "attemptId"),
            id,
            Json.text(body, "leaseToken"));
    if (a == null
        || !"SUCCEEDED".equals(a.get("state"))
        || !completeHash(body)
            .equals(Json.read(s(a, "metrics_json")).path("completionHash").asText()))
      throw new ApiException(409, "STALE_ATTEMPT", "完成清单不一致");
    return job(id);
  }

  public Object complete(String id, JsonNode body) {
    Json.fields(body, "attemptId", "leaseToken", "outputs", "metrics");
    Map<String, Object> done = db.read(() -> alreadyComplete(id, body));
    if (done != null) return done;
    Map<String, Object> j = db.read(() -> lease(id, body, false));
    if (FaceDetection.isFaceJob(j)) return completeFaceDetection(id, body);
    if (ObjectSelection.isJob(j)) return completeObjectSelection(id, body);
    if ("ANALYZE".equals(j.get("type"))) return completeAnalysis(id, body);
    List<Output> outputs = validateOutputs(j, body);
    JsonNode metadata = body.path("metrics").path("metadata");
    if ("INGEST".equals(j.get("type"))) validateMetadata(metadata);
    return db.tx(
        () -> {
          Map<String, Object> repeat = alreadyComplete(id, body);
          if (repeat != null) return repeat;
          Map<String, Object> live = lease(id, body, false);
          String attempt = body.path("attemptId").asText();
          for (Output output : outputs) {
            String artifact = Json.id(),
                blob = Json.id(),
                ext = output.mime.equals("image/png") ? ".png" : ".jpg";
            String key =
                "EXPORT".equals(live.get("type"))
                    ? "exports/" + id + "/" + artifact + ext
                    : "renders/" + id + "/" + artifact + ext;
            store.move(output.key, key);
            String kind =
                output.role.equals("EXPORT")
                    ? "EXPORT"
                    : Set.of("THUMBNAIL", "PROXY").contains(output.role) ? "PROXY" : "RENDER";
            db.execute(
                "INSERT INTO"
                    + " file_blob(id,storage_key,sha256,byte_size,kind,mime_type,width,height,state,created_at)"
                    + " VALUES(?,?,?,?,?,?,?,?,'READY',?)",
                blob,
                key,
                output.hash,
                output.size,
                kind,
                output.mime,
                output.width,
                output.height,
                now());
            db.execute(
                "INSERT INTO"
                    + " artifact(id,job_id,attempt_id,blob_id,role,pipeline_version,created_at)"
                    + " VALUES(?,?,?,?,?,'dual-v2',?)",
                artifact,
                id,
                attempt,
                blob,
                output.role,
                now());
          }
          if ("INGEST".equals(live.get("type"))) {
            String photo = s(live, "photo_id");
            Map<String, Object> p = catalog.row(photo);
            String revision = s(p, "current_revision_id");
            if (revision == null)
              revision =
                  catalog.insertRevision(
                      photo,
                      null,
                      recipes.defaults(
                          photo, s(p, "sha256"), metadata.path("orientation").asInt(1)),
                      "原始照片");
            db.execute(
                "UPDATE photo_asset SET"
                    + " import_state='READY',metadata_json=?,current_revision_id=?,version=version+1"
                    + " WHERE id=?",
                Json.str(metadata),
                revision,
                photo);
            db.execute(
                "UPDATE file_blob SET width=?,height=? WHERE id=?",
                metadata.path("width").asInt(),
                metadata.path("height").asInt(),
                p.get("original_blob_id"));
          }
          ObjectNode metrics = Json.obj();
          if (body.path("metrics").isObject()) metrics.setAll((ObjectNode) body.get("metrics"));
          metrics.put("completionHash", completeHash(body));
          db.execute(
              "UPDATE job_attempt SET state='SUCCEEDED',finished_at=?,metrics_json=? WHERE id=?",
              now(),
              Json.str(metrics),
              attempt);
          db.execute(
              "UPDATE job SET"
                  + " state='SUCCEEDED',progress=1,stage='DONE',lease_until=NULL,error_code=NULL,updated_at=?"
                  + " WHERE id=?",
              now(),
              id);
          return job(id);
        });
  }

  Object completeFaceDetection(String id, JsonNode body) {
    return db.tx(() -> {
      Map<String, Object> repeat = alreadyComplete(id, body);
      if (repeat != null) return repeat;
      Map<String, Object> live = lease(id, body, false);
      String version = FaceDetection.validateRequest(Json.read(s(live, "request_json")));
      if (!body.path("outputs").isArray() || !body.path("outputs").isEmpty())
        throw ApiException.bad("人脸检测不得提交文件产物");
      Map<String, Object> photo = catalog.row(s(live, "photo_id"));
      FaceDetection.requireSource(db, catalog, photo);
      FaceDetection.validate(body.path("metrics"), photo, version);
      FaceDetection.verifySource(store, photo);
      // Recheck after source hashing, before publishing any result.
      lease(id, body, false);
      ObjectNode metrics = ((ObjectNode) body.path("metrics")).deepCopy();
      metrics.put("completionHash", completeHash(body));
      db.execute("UPDATE job_attempt SET state='SUCCEEDED',finished_at=?,metrics_json=? WHERE id=?",
          now(), Json.str(metrics), body.path("attemptId").asText());
      db.execute("UPDATE job SET state='SUCCEEDED',progress=1,stage='DONE',lease_until=NULL,error_code=NULL,updated_at=? WHERE id=?", now(), id);
      return job(id);
    });
  }

  Object completeObjectSelection(String id, JsonNode body) {
    return db.tx(() -> {
      Map<String, Object> repeat = alreadyComplete(id, body);
      if (repeat != null) return repeat;
      Map<String, Object> live = lease(id, body, false);
      JsonNode request = Json.read(s(live, "request_json"));
      ObjectSelection.validateAnalysisRequest(request);
      if (!body.path("outputs").isArray() || !body.path("outputs").isEmpty())
        throw ApiException.bad("物体贴合不得提交文件产物");
      Map<String, Object> photo = catalog.row(s(live, "photo_id"));
      FaceDetection.requireSource(db, catalog, photo);
      ObjectSelection.validate(body.path("metrics"), photo, request);
      FaceDetection.verifySource(store, photo);
      // Recheck the lease after hashing the source, before publishing the result.
      lease(id, body, false);
      ObjectNode metrics = ((ObjectNode) body.path("metrics")).deepCopy();
      metrics.put("completionHash", completeHash(body));
      db.execute("UPDATE job_attempt SET state='SUCCEEDED',finished_at=?,metrics_json=? WHERE id=?",
          now(), Json.str(metrics), body.path("attemptId").asText());
      db.execute("UPDATE job SET state='SUCCEEDED',progress=1,stage='DONE',lease_until=NULL,error_code=NULL,updated_at=? WHERE id=?", now(), id);
      return job(id);
    });
  }
  Object completeAnalysis(String id, JsonNode body) {
    return db.tx(() -> {
      Map<String, Object> repeat = alreadyComplete(id, body);
      if (repeat != null) return repeat;
      Map<String, Object> live = lease(id, body, false);
      JsonNode request = Json.read(s(live, "request_json"));
      Json.fields(request, "analysisVersion");
      if (!CullingAnalysis.VERSION.equals(Json.text(request, "analysisVersion")))
        throw ApiException.bad("ANALYZE请求版本无效");
      if (!body.path("outputs").isArray() || !body.path("outputs").isEmpty())
        throw ApiException.bad("ANALYZE不得提交文件产物");
      db.required("SELECT i.run_id FROM culling_run_item i JOIN culling_run r ON r.id=i.run_id"
          + " WHERE i.job_id=? AND i.photo_id=? AND r.algorithm_version=?", id, live.get("photo_id"), CullingAnalysis.VERSION);
      Map<String, Object> photo = catalog.row(s(live, "photo_id"));
      JsonNode analysis = CullingAnalysis.validate(body.path("metrics"), photo);
      Path source = store.resolve(s(photo, "storage_key"));
      try {
        if (!Files.isRegularFile(source, LinkOption.NOFOLLOW_LINKS)
            || Files.size(source) != ((Number) photo.get("byte_size")).longValue()
            || !store.hash(source).equalsIgnoreCase(s(photo, "sha256")))
          throw ApiException.bad("分析原图已改变或不可读取");
      } catch (IOException failure) {
        throw ApiException.bad("分析原图不可读取");
      }
      // Hashing may take time. Recheck the lease before any persistent analysis writes.
      lease(id, body, false);
      String pixelHash = analysis.path("sourcePixelHash").asText().toLowerCase(Locale.ROOT);
      Map<String, Object> existing = db.one("SELECT * FROM photo_analysis WHERE photo_id=? AND source_pixel_hash=? AND analysis_version=?",
          live.get("photo_id"), pixelHash, CullingAnalysis.VERSION);
      String analysisId;
      if (existing == null) {
        analysisId = Json.id();
        db.execute("INSERT INTO photo_analysis(id,photo_id,source_pixel_hash,analysis_version,model_manifest_json,result_json,created_at) VALUES(?,?,?,?,'[]',?,?)",
            analysisId, live.get("photo_id"), pixelHash, CullingAnalysis.VERSION, Json.str(analysis), now());
      } else {
        if (!Json.canonical(Json.read(s(existing, "result_json"))).equals(Json.canonical(analysis))
            || !Json.read(s(existing, "model_manifest_json")).equals(Json.M.createArrayNode()))
          throw new ApiException(409, "ANALYSIS_CONFLICT", "相同版本和像素的分析结果不一致");
        analysisId = s(existing, "id");
      }
      if (db.execute("UPDATE culling_run_item SET analysis_id=? WHERE job_id=? AND analysis_id IS NULL", analysisId, id) != 1)
        throw new ApiException(409, "STALE_ATTEMPT", "选片项已切换到其他任务");
      ObjectNode metrics = ((ObjectNode) body.path("metrics")).deepCopy();
      metrics.put("completionHash", completeHash(body));
      db.execute("UPDATE job_attempt SET state='SUCCEEDED',finished_at=?,metrics_json=? WHERE id=?",
          now(), Json.str(metrics), body.path("attemptId").asText());
      db.execute("UPDATE job SET state='SUCCEEDED',progress=1,stage='DONE',lease_until=NULL,error_code=NULL,updated_at=? WHERE id=?", now(), id);
      return job(id);
    });
  }

  List<Output> validateOutputs(Map<String, Object> job, JsonNode body) {
    JsonNode list = body.path("outputs");
    if (!list.isArray()) throw ApiException.bad("outputs需要数组");
    JsonNode request = Json.read(s(job, "request_json"));
    if (!request.has("detailRegion") && body.path("metrics").has("detailRegion"))
      throw ApiException.bad("非局部任务不能回填detailRegion");
    Set<String> expected =
        s(job, "type").equals("INGEST") ? Set.of("THUMBNAIL", "PROXY") : Set.of(s(job, "type"));
    Set<String> roles = new HashSet<>(), keys = new HashSet<>();
    List<Output> out = new ArrayList<>();
    String prefix = "tmp/" + job.get("id") + "/" + body.path("attemptId").asText() + "/";
    for (JsonNode n : list) {
      Json.fields(n, "role", "tempKey", "sha256", "size", "mime", "width", "height");
      String role = Json.text(n, "role"),
          key = Json.text(n, "tempKey"),
          hash = Json.text(n, "sha256"),
          mime = Json.text(n, "mime");
      if (!expected.contains(role)
          || !roles.add(role)
          || !keys.add(key)
          || !key.startsWith(prefix)
          || !hash.matches("[a-f0-9]{64}")
          || !Set.of("image/png", "image/jpeg").contains(mime))
        throw ApiException.bad("产物清单或路径不合法");
      if (request.has("detailRegion"))
        validateDetailRegion(job, request, n, body.path("metrics"));
      if (role.equals("EXPORT")) validateExportDimensions(job, n);
      if (role.equals("EXPORT")
          && !mime.equals("PNG".equals(request.at("/options/format").asText()) ? "image/png" : "image/jpeg"))
        throw ApiException.bad("导出格式与请求不符");
      int width = Json.integer(n, "width", 0, 1, 100000),
          height = Json.integer(n, "height", 0, 1, 100000);
      if (width == 0
          || height == 0
          || !n.path("size").isIntegralNumber()
          || !n.path("size").canConvertToLong()
          || n.path("size").asLong() <= 0) throw ApiException.bad("产物尺寸或大小错误");
      Path file = store.resolve(key);
      try {
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)
            || Files.size(file) != n.path("size").asLong()
            || !store.hash(file).equals(hash)) throw ApiException.bad("产物不存在或哈希/大小不一致");
        try (ImageInputStream input = ImageIO.createImageInputStream(file.toFile())) {
          Iterator<ImageReader> readers = ImageIO.getImageReaders(input);
          if (!readers.hasNext()) throw ApiException.bad("产物不是有效图像");
          ImageReader reader = readers.next();
          try {
            reader.setInput(input);
            String actual = reader.getFormatName().toLowerCase(Locale.ROOT);
            if (!(mime.equals("image/png") && actual.equals("png")
                    || mime.equals("image/jpeg") && (actual.equals("jpeg") || actual.equals("jpg")))
                || reader.getWidth(0) != width
                || reader.getHeight(0) != height) throw ApiException.bad("产物格式或尺寸不一致");
          } finally {
            reader.dispose();
          }
        }
      } catch (IOException e) {
        throw ApiException.bad("产物不可读取");
      }
      if (Set.of("PROXY", "PREVIEW").contains(role)
          && Math.max(width, height)
              > (role.equals("PREVIEW")
                  ? request.path("maxEdge").asInt(1600)
                  : 1600)) throw ApiException.bad("预览超过1600像素");
      if (role.equals("THUMBNAIL") && Math.max(width, height) > 512)
        throw ApiException.bad("缩略图过大");
      out.add(new Output(role, key, hash, n.path("size").asLong(), mime, width, height));
    }
    if (!roles.equals(expected)) throw ApiException.bad("缺少必须的产物角色");
    return out;
  }

  private static int detailStart(double center, int size) {
    int start = (int) Math.floor(center * size) - DETAIL_EDGE / 2;
    return Math.max(0, Math.min(start, size - DETAIL_EDGE));
  }

  private void validateDetailRegion(Map<String, Object> job, JsonNode request, JsonNode output,
      JsonNode metrics) {
    if (!"PREVIEW".equals(job.get("type")) || !"image/png".equals(output.path("mime").asText())
        || !request.has("draftHash") || !request.has("basisRevisionId")
        || !"EXACT".equals(request.path("previewQuality").asText())
        || request.path("maxEdge").asInt() != DETAIL_EDGE
        || (metrics.has("effectivePreviewQuality")
            && !"EXACT".equals(metrics.path("effectivePreviewQuality").asText())))
      throw ApiException.bad("局部预览必须是EXACT草稿PNG");

    // Even a legacy thumbnail can have the right dimensions. Require the final-grid rectangle.
    JsonNode region = metrics.path("detailRegion"), center = request.path("detailRegion");
    Json.fields(region, "left", "top", "width", "height", "fullWidth", "fullHeight");
    RenderSize full = renderSize(job, request.path("recipe"));
    int width = Math.min(DETAIL_EDGE, full.width), height = Math.min(DETAIL_EDGE, full.height);
    requirePixel(region, "fullWidth", full.width);
    requirePixel(region, "fullHeight", full.height);
    requirePixel(region, "width", width);
    requirePixel(region, "height", height);
    requirePixel(region, "left", detailStart(center.path("x").asDouble(), full.width));
    requirePixel(region, "top", detailStart(center.path("y").asDouble(), full.height));
    if (output.path("width").asInt() != width || output.path("height").asInt() != height)
      throw ApiException.bad("局部预览产物尺寸与成片不符");
  }

  private static void requirePixel(JsonNode region, String key, int expected) {
    JsonNode value = region.path(key);
    if (!value.isIntegralNumber() || !value.canConvertToInt() || value.intValue() != expected)
      throw ApiException.bad("局部预览metrics.detailRegion." + key + "与成片不符");
  }

  void validateExportDimensions(Map<String, Object> job, JsonNode output) {
    JsonNode request = Json.read(s(job, "request_json"));
    RenderSize full = renderSize(job, request.path("recipe"));
    if (output.path("width").asInt() != full.width || output.path("height").asInt() != full.height)
      throw ApiException.bad("导出尺寸与固定版本构图不符");
  }

  private record RenderSize(int width, int height) {}

  private RenderSize renderSize(Map<String, Object> job, JsonNode recipe) {
    JsonNode metadata = Json.read(s(catalog.row(s(job, "photo_id")), "metadata_json"));
    int width = metadata.path("width").asInt(), height = metadata.path("height").asInt();
    JsonNode framing = recipe.path("framing"), crop = framing.path("crop");
    int left = Math.min(width - 1, (int) Math.floor(crop.path("x").asDouble() * width));
    int top = Math.min(height - 1, (int) Math.floor(crop.path("y").asDouble() * height));
    int right =
        Math.min(
            width,
            Math.max(
                left + 1,
                (int)
                    Math.ceil(
                        (crop.path("x").asDouble() + crop.path("width").asDouble()) * width)));
    int bottom =
        Math.min(
            height,
            Math.max(
                top + 1,
                (int)
                    Math.ceil(
                        (crop.path("y").asDouble() + crop.path("height").asDouble()) * height)));
    int expectedWidth = right - left, expectedHeight = bottom - top;
    if (framing.path("rotateQuarterTurns").asInt() % 2 == 1) {
      int swap = expectedWidth;
      expectedWidth = expectedHeight;
      expectedHeight = swap;
    }
    if (Recipe.requiresSuperResolution(recipe)) {
      expectedWidth *= 2;
      expectedHeight *= 2;
    }
    return new RenderSize(expectedWidth, expectedHeight);
  }

  void validateMetadata(JsonNode meta) {
    if (!meta.isObject()
        || Json.integer(meta, "width", 0, 1, 100000) == 0
        || Json.integer(meta, "height", 0, 1, 100000) == 0) throw ApiException.bad("导入缺少源尺寸");
    Json.integer(meta, "orientation", 1, 1, 8);
    Json.bool(meta, "isRaw", false);
    if (!Set.of("JPEG", "PNG", "RAW").contains(meta.path("format").asText()))
      throw ApiException.bad("导入格式元数据错误");
  }
}

package cn.digitaltart.studio;

import static cn.digitaltart.studio.Catalog.*;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;
import org.springframework.stereotype.Service;

@Service
public class Culling {
  final Database db;
  final Catalog catalog;
  final Jobs jobs;
  static final Set<String> TERMINAL = Set.of("SUCCEEDED", "FAILED", "CANCELLED");

  public Culling(Database db, Catalog catalog, Jobs jobs) {
    this.db = db;
    this.catalog = catalog;
    this.jobs = jobs;
  }

  public Object create(String projectId, JsonNode body, String key) {
    Json.fields(body, "photoIds");
    if (key == null || key.isBlank() || key.length() > 200 || key.chars().anyMatch(Character::isISOControl))
      throw ApiException.bad("请提供1..200字符的Idempotency-Key");
    JsonNode ids = body.path("photoIds");
    if (!ids.isArray() || ids.isEmpty() || ids.size() > 20)
      throw ApiException.bad("选片范围必须为1..20张照片");
    Set<String> unique = new HashSet<>();
    for (JsonNode id : ids)
      if (!id.isTextual() || id.asText().isBlank() || !unique.add(id.asText()))
        throw ApiException.bad("photoIds必须为唯一且非空的字符串");
    String hash = Json.hash(projectId + ":" + Json.canonical(body));
    return db.tx(() -> {
      catalog.requireProject(projectId);
      Map<String, Object> prior = db.one("SELECT * FROM culling_run WHERE idempotency_key=?", key);
      if (prior != null) {
        if (!hash.equals(prior.get("request_hash")))
          throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "幂等键已用于其他选片范围");
        return view(s(prior, "id"));
      }
      List<Map<String, Object>> photos = new ArrayList<>();
      for (JsonNode id : ids) {
        Map<String, Object> p = catalog.row(id.asText());
        if (!projectId.equals(p.get("project_id"))) throw ApiException.bad("照片不属于当前项目");
        catalog.ready(p);
        Map<String, Object> blob = db.required("SELECT state FROM file_blob WHERE id=?", p.get("original_blob_id"));
        if (!"READY".equals(blob.get("state"))) throw new ApiException(409, "SOURCE_UNAVAILABLE", "原图当前不可用");
        photos.add(p);
      }
      for (Map<String, Object> p : photos) {
        String decoder = decoder(p);
        if (!jobs.supports("ANALYZE", decoder))
          throw new ApiException(503, "ANALYZE_UNAVAILABLE", "本地分析worker未在线或不支持所选照片格式，请启动支持ANALYZE的worker", true);
      }
      String run = Json.id();
      db.execute("INSERT INTO culling_run(id,project_id,algorithm_version,idempotency_key,request_hash,created_at) VALUES(?,?,?,?,?,?)",
          run, projectId, CullingAnalysis.VERSION, key, hash, now());
      int ordinal = 0;
      for (Map<String, Object> p : photos) {
        String job = catalog.enqueue(projectId, s(p, "id"), null, "ANALYZE",
            Json.obj().put("analysisVersion", CullingAnalysis.VERSION), 0);
        db.execute("INSERT INTO culling_run_item(run_id,project_id,photo_id,ordinal,job_id) VALUES(?,?,?,?,?)",
            run, projectId, p.get("id"), ordinal++, job);
      }
      return view(run);
    });
  }

  static String decoder(Map<String, Object> p) {
    JsonNode meta = Json.read(s(p, "metadata_json"));
    String decoder = meta.path("isRaw").asBoolean() ? "RAW" : meta.path("format").asText();
    return Set.of("JPEG", "PNG", "RAW").contains(decoder) ? decoder
        : "image/jpeg".equals(p.get("mime_type")) ? "JPEG"
        : "image/png".equals(p.get("mime_type")) ? "PNG" : "RAW";
  }

  public Object list(String projectId) {
    return db.read(() -> {
      catalog.requireProject(projectId);
      return map("items", db.query("SELECT * FROM culling_run WHERE project_id=? ORDER BY created_at DESC,id DESC LIMIT 20", projectId)
          .stream().map(run -> summary(run, rows(s(run, "id")))).toList());
    });
  }

  public Object get(String id) {
    return db.read(() -> view(id));
  }

  List<Map<String, Object>> rows(String id) {
    return db.query("SELECT i.*,p.display_name,j.state,j.progress,j.stage,j.error_code,a.result_json"
        + " FROM culling_run_item i JOIN photo_asset p ON p.id=i.photo_id JOIN job j ON j.id=i.job_id"
        + " LEFT JOIN photo_analysis a ON a.id=i.analysis_id WHERE i.run_id=? ORDER BY i.ordinal,i.photo_id", id);
  }

  Map<String, Object> summary(Map<String, Object> run, List<Map<String, Object>> rows) {
    int completed = 0, failed = 0, cancelled = 0;
    for (Map<String, Object> row : rows) {
      switch (s(row, "state")) {
        case "SUCCEEDED" -> completed++;
        case "FAILED" -> failed++;
        case "CANCELLED" -> cancelled++;
      }
    }
    int total = rows.size();
    String state = completed + failed + cancelled < total ? "RUNNING"
        : completed == total ? "SUCCEEDED" : completed > 0 ? "PARTIAL"
        : failed > 0 ? "FAILED" : "CANCELLED";
    return map("id", run.get("id"), "projectId", run.get("project_id"),
        "algorithmVersion", run.get("algorithm_version"), "state", state, "total", total,
        "completed", completed, "failed", failed, "cancelled", cancelled,
        "createdAt", run.get("created_at"), "version", run.get("version"));
  }

  Object artifact(String photoId, String role) {
    Map<String, Object> artifact = db.one("SELECT a.id FROM artifact a JOIN job j ON j.id=a.job_id"
        + " JOIN file_blob b ON b.id=a.blob_id WHERE j.photo_id=? AND j.type='INGEST'"
        + " AND j.state='SUCCEEDED' AND a.role=? AND b.state='READY' ORDER BY a.created_at DESC,a.id DESC LIMIT 1", photoId, role);
    return artifact == null ? null : artifact.get("id");
  }

  Map<String, Object> view(String id) {
    Map<String, Object> run = db.required("SELECT * FROM culling_run WHERE id=?", id);
    List<Map<String, Object>> rows = rows(id);
    Map<String, Object> result = summary(run, rows);
    List<Map<String, Object>> items = new ArrayList<>();
    List<CullingAnalysis.Member> successful = new ArrayList<>();
    for (Map<String, Object> row : rows) {
      String photo = s(row, "photo_id");
      JsonNode analysis = row.get("result_json") == null ? null : Json.read(s(row, "result_json"));
      items.add(map("photoId", photo, "displayName", row.get("display_name"),
          "thumbnailArtifactId", artifact(photo, "THUMBNAIL"), "previewArtifactId", artifact(photo, "PROXY"),
          "jobId", row.get("job_id"), "jobState", row.get("state"), "progress", row.get("progress"),
          "stage", row.get("stage"), "errorCode", row.get("error_code"), "decision", row.get("decision"), "analysis", analysis));
      if ("SUCCEEDED".equals(row.get("state")) && analysis != null)
        successful.add(new CullingAnalysis.Member(photo, num(row, "ordinal"), analysis));
    }
    result.put("items", items);
    result.put("groups", rows.stream().allMatch(row -> TERMINAL.contains(s(row, "state")))
        ? CullingAnalysis.groups(successful) : List.of());
    return result;
  }

  public Object decisions(String id, JsonNode body) {
    Json.fields(body, "expectedVersion", "items");
    int expected = Json.integer(body, "expectedVersion", -1, 0, Integer.MAX_VALUE);
    if (expected < 0) throw ApiException.bad("请提供expectedVersion");
    JsonNode items = body.path("items");
    if (!items.isArray() || items.isEmpty() || items.size() > 20)
      throw ApiException.bad("决策范围必须为1..20项");
    Map<String, String> updates = new LinkedHashMap<>();
    for (JsonNode item : items) {
      Json.fields(item, "photoId", "decision");
      String photo = Json.text(item, "photoId"), decision = Json.text(item, "decision");
      if (!Set.of("KEEP", "SKIP", "UNREVIEWED").contains(decision) || updates.put(photo, decision) != null)
        throw ApiException.bad("人工决策无效或photoId重复");
    }
    return db.tx(() -> {
      Map<String, Object> run = db.required("SELECT * FROM culling_run WHERE id=?", id);
      if (num(run, "version") != expected) throw ApiException.conflict("选片决策已更改，请重新加载后再提交");
      for (Map.Entry<String, String> update : updates.entrySet())
        if (db.execute("UPDATE culling_run_item SET decision=? WHERE run_id=? AND photo_id=?", update.getValue(), id, update.getKey()) != 1)
          throw ApiException.bad("决策照片不属于当前选片运行");
      db.execute("UPDATE culling_run SET version=version+1 WHERE id=?", id);
      return view(id);
    });
  }
}

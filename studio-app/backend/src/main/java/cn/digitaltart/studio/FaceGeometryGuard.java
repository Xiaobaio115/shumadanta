package cn.digitaltart.studio;

import static cn.digitaltart.studio.Catalog.s;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.*;

/** Admission check for normalized edits only. Existing revisions retain their render semantics. */
final class FaceGeometryGuard {
  private static final Set<String> FACE = Set.of("FACE_WIDTH", "JAW_WIDTH", "CHIN_LENGTH",
      "EYE_WIDTH", "EYE_HEIGHT", "NOSE_WIDTH", "LIP_WIDTH");
  private static final String JOB = "faceLandmarksJobId";

  private FaceGeometryGuard() {}

  // Caller has checked the photo version and current revision inside the same transaction.
  static void check(Catalog catalog, Map<String, Object> photo, String basis, JsonNode body, JsonNode recipe) {
    String jobId = body.has(JOB) ? Json.text(body, JOB) : null;
    JsonNode geometry = recipe.path("geometry");
    List<JsonNode> targets = active(geometry, false);
    if (targets.stream().noneMatch(FaceGeometryGuard::isFace)) return;
    List<JsonNode> manual = active(geometry, true);
    JsonNode previous = (JsonNode) catalog.revision(basis, s(photo, "id")).get("recipe");
    JsonNode old = previous.path("geometry");
    if (subsequence(active(old, false), targets) && subsequence(active(old, true), manual)) return;

    if (!manual.isEmpty() || !targets.stream().allMatch(FaceGeometryGuard::isFace))
      throw ApiException.bad("五官形变无法与手动液化或身体形变混用，请先归零或停用冲突形变");
    if (jobId == null) throw ApiException.bad("有效五官形变变更需要 faceLandmarksJobId，请重新定位五官");
    // Recipe.normalize reconstructs source, so check any explicit input values against that result.
    JsonNode input = body.path("recipe").path("source");
    for (String key : List.of("photoId", "originalSha256", "orientation"))
      if (input.has(key) && !input.get(key).equals(recipe.path("source").get(key)))
        throw ApiException.bad("五官形变来源与当前照片不符，请重新定位五官");
    JsonNode detection = landmarks(catalog, photo, jobId);
    checkFaces(targets, detection);
  }

  private static boolean isFace(JsonNode target) {
    return FACE.contains(target.path("feature").asText());
  }

  private static List<JsonNode> active(JsonNode geometry, boolean manual) {
    List<JsonNode> result = new ArrayList<>();
    for (JsonNode op : geometry.path(manual ? "manualControlPoints" : "targets")) {
      if (!op.path("enabled").asBoolean() || op.path(manual ? "strength" : "amount").asDouble() == 0) continue;
      if (manual && op.path("dx").asDouble() == 0 && op.path("dy").asDouble() == 0) continue;
      result.add(op);
    }
    return result;
  }

  // IDs and all effective fields must survive in render order. JSON 1 and 1.0 render identically.
  private static boolean subsequence(List<JsonNode> old, List<JsonNode> next) {
    int cursor = 0;
    for (JsonNode op : next) {
      while (cursor < old.size() && !old.get(cursor).equals(FaceGeometryGuard::compareValue, op)) cursor++;
      if (cursor == old.size()) return false;
      cursor++;
    }
    return true;
  }

  private static int compareValue(JsonNode a, JsonNode b) {
    if (a.isNumber() && b.isNumber()) return a.decimalValue().compareTo(b.decimalValue());
    return a.equals(b) ? 0 : 1;
  }

  private static JsonNode landmarks(Catalog catalog, Map<String, Object> photo, String jobId) {
    Map<String, Object> row = catalog.db.one("""
        SELECT a.metrics_json FROM job j JOIN job_attempt a ON a.job_id=j.id AND a.id=j.active_attempt_id
        WHERE j.id=? AND j.photo_id=? AND j.type='ANALYZE' AND j.state='SUCCEEDED'
          AND a.state='SUCCEEDED' AND json_extract(j.request_json,'$.analysisVersion')=?
        """, jobId, photo.get("id"), FaceDetection.LANDMARKS_VERSION);
    if (row == null) throw ApiException.bad("找不到当前照片已成功的精细定位任务，请重新定位五官");
    FaceDetection.requireSource(catalog.db, catalog, photo);
    JsonNode metrics = Json.read(s(row, "metrics_json"));
    // Jobs.completeFaceDetection appends this after validating the worker metrics.
    if (metrics instanceof ObjectNode object) object.remove("completionHash");
    JsonNode detection = FaceDetection.validate(metrics, photo, FaceDetection.LANDMARKS_VERSION);
    if (detection.path("truncated").asBoolean() || detection.path("skippedFaces").asInt() != 0)
      throw ApiException.bad("部分人物缺少完整定位，无法确认邻脸安全，请重新定位或归零");
    return detection;
  }

  private record Bounds(double left, double top, double right, double bottom) {
    static Bounds of(JsonNode face) {
      double x = face.get("x").asDouble(), y = face.get("y").asDouble();
      double r = x + face.get("width").asDouble(), b = y + face.get("height").asDouble();
      for (JsonNode p : face.get("mesh")) {
        x = Math.min(x, p.get(0).asDouble()); y = Math.min(y, p.get(1).asDouble());
        r = Math.max(r, p.get(0).asDouble()); b = Math.max(b, p.get(1).asDouble());
      }
      return new Bounds(x, y, r, b);
    }

    boolean contains(JsonNode p) {
      double x = p.get(0).asDouble(), y = p.get(1).asDouble();
      return x >= left - 1e-10 && x <= right + 1e-10 && y >= top - 1e-10 && y <= bottom + 1e-10;
    }

    boolean touches(Footprint p, int w, int h) {
      double dx = Math.max(0, Math.max(left * (w - 1) - p.x, p.x - Math.min(w - 1, right * w)));
      double dy = Math.max(0, Math.max(top * (h - 1) - p.y, p.y - Math.min(h - 1, bottom * h)));
      return Math.hypot(dx, dy) <= p.radius;
    }
  }

  private static void checkFaces(List<JsonNode> targets, JsonNode detection) {
    Map<String, Bounds> faces = new LinkedHashMap<>();
    for (JsonNode face : detection.get("faces")) faces.put("face-shape-" + face.get("id").asText(), Bounds.of(face));
    for (JsonNode target : targets) {
      String owner = target.get("groupId").asText();
      if (!faces.containsKey(owner)) throw ApiException.bad("目标与当前人物不匹配，请重新定位五官");
      for (JsonNode p : target.get("anchors"))
        for (var face : faces.entrySet())
          if (face.getKey().equals(owner) != face.getValue().contains(p))
            throw ApiException.bad("无法确认五官锚点归属，请重新定位或归零");
    }
    if (faces.size() == 1) return;
    int w = detection.get("width").asInt(), h = detection.get("height").asInt();
    checkCanvas(targets, faces, w, h);
    // Match parametric-geometry.ts for every FAST edge and both thumbnail rounding directions.
    int longest = Math.max(w, h);
    for (int edge = 64; edge <= 1600 && edge < longest; edge++) {
      double scaled = (double) Math.min(w, h) * edge / longest;
      for (int side = Math.max(1, (int) scaled); side <= Math.ceil(scaled); side++)
        checkCanvas(targets, faces, w >= h ? edge : side, w >= h ? side : edge);
    }
  }

  private record Footprint(String owner, double x, double y, double radius) {}

  private static void checkCanvas(List<JsonNode> targets, Map<String, Bounds> faces, int w, int h) {
    List<Footprint> points = new ArrayList<>();
    double side = Math.min(w, h);
    for (JsonNode t : targets) {
      String owner = t.get("groupId").asText();
      boolean chin = "CHIN_LENGTH".equals(t.get("feature").asText());
      JsonNode anchors = t.get("anchors");
      for (int i = 0; i < anchors.size(); i += 2) {
        JsonNode a = anchors.get(i), b = anchors.get(i + 1);
        double dx = (b.get(0).asDouble() - a.get(0).asDouble()) * (w - 1) / side;
        double dy = (b.get(1).asDouble() - a.get(1).asDouble()) * (h - 1) / side;
        double length = Math.hypot(dx, dy);
        if (length == 0) continue;
        double r = Math.max(.006, Math.min(.25, length * (chin ? .22 : .45))) * side;
        double distance = Math.min(length * (chin ? .035 : .08) * side, r * .25) * t.get("amount").asDouble();
        for (int j = chin ? 1 : 0; j < 2; j++) {
          JsonNode anchor = anchors.get(i + j);
          double shift = j == 0 ? -distance : distance;
          // Include inverse sampling and the bilinear interpolation margin.
          Footprint p = new Footprint(owner, anchor.get(0).asDouble() * (w - 1) + dx / length * shift,
              anchor.get(1).asDouble() * (h - 1) + dy / length * shift, r + Math.abs(distance) + Math.sqrt(2));
          for (var face : faces.entrySet())
            if (!owner.equals(face.getKey()) && face.getValue().touches(p, w, h))
              throw ApiException.bad("形变影响或采样范围可能触及邻脸，请降低强度或归零");
          for (Footprint q : points)
            if (!owner.equals(q.owner) && Math.hypot(p.x - q.x, p.y - q.y) <= p.radius + q.radius)
              throw ApiException.bad("不同人物的五官采样范围重叠，请归零或停用冲突形变");
          points.add(p);
        }
      }
    }
  }
}

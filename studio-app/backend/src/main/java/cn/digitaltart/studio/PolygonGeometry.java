package cn.digitaltart.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import java.util.ArrayList;
import java.util.List;

/** Geometry for POLYGON v2 only. V1 validation deliberately retains its historical semantics. */
final class PolygonGeometry {
  static final double EPSILON = 1e-12;
  static final double MIN_RING_AREA = 1e-6;
  static final int MAX_HOLES = 16;
  static final int MAX_POINTS = 1024;

  private PolygonGeometry() {}

  record Polygon(ArrayNode points, ArrayNode holes, double area) {}
  private record Ring(ArrayNode normalized, double[][] points, double area) {}

  static Polygon normalize(JsonNode points, JsonNode holes, String at) {
    if (holes == null || !holes.isArray() || holes.size() > MAX_HOLES)
      throw invalid(at + ".holes", "需要0–16个内部轮廓");
    int total = pointCount(points, at + ".points");
    for (int i = 0; i < holes.size(); i++) total += pointCount(holes.get(i), at + ".holes[" + i + "]");
    if (total > MAX_POINTS) throw invalid(at, "外轮廓与孔洞总点数最多1024");
    Ring outer = ring(points, at + ".points");
    List<Ring> inner = new ArrayList<>();
    ArrayNode normalizedHoles = Json.M.createArrayNode();
    double area = outer.area();
    for (int i = 0; i < holes.size(); i++) {
      String name = at + ".holes[" + i + "]";
      Ring hole = ring(holes.get(i), name);
      // Endpoint containment alone misses an edge crossing a concave exterior.
      if (intersects(outer.points(), hole.points()) || !inside(hole.points()[0], outer.points()))
        throw invalid(name, "孔洞必须严格位于外轮廓内部且不能接触边界");
      for (Ring previous : inner) {
        if (intersects(previous.points(), hole.points())
            || inside(hole.points()[0], previous.points())
            || inside(previous.points()[0], hole.points()))
          throw invalid(name, "孔洞不能交叉、接触、重叠或嵌套");
      }
      inner.add(hole);
      normalizedHoles.add(hole.normalized());
      area -= hole.area();
    }
    if (area <= EPSILON) throw invalid(at, "排除孔洞后选区面积必须为正");
    return new Polygon(outer.normalized(), normalizedHoles, area);
  }

  static ArrayNode normalizeOutline(JsonNode points, String at) {
    return ring(points, at).normalized();
  }

  private static int pointCount(JsonNode points, String at) {
    if (points == null || !points.isArray() || points.size() < 3 || points.size() > 256)
      throw invalid(at, "需要3–256个顶点");
    return points.size();
  }

  private static Ring ring(JsonNode input, String at) {
    int count = pointCount(input, at);
    double[][] points = new double[count][2];
    ArrayNode normalized = Json.M.createArrayNode();
    for (int i = 0; i < count; i++) {
      JsonNode point = input.get(i);
      if (!point.isArray() || point.size() != 2) throw invalid(at + "[" + i + "]", "需要[x,y]二元数组");
      for (int j = 0; j < 2; j++) {
        JsonNode value = point.get(j);
        if (!value.isNumber() || !Double.isFinite(value.doubleValue())
            || value.doubleValue() < 0 || value.doubleValue() > 1)
          throw invalid(at + "[" + i + "][" + j + "]", "需要0–1之间的有限数值");
        points[i][j] = value.doubleValue();
      }
      normalized.add(Json.M.createArrayNode().add(points[i][0]).add(points[i][1]));
    }
    double twiceArea = 0;
    for (int i = 0; i < count; i++) {
      double[] a = points[i], b = points[(i + 1) % count], c = points[(i + 2) % count];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= EPSILON)
        throw invalid(at, "轮廓存在重复相邻顶点");
      // Forward collinear samples are valid; adjacent edges doubling back are not.
      if (Math.abs(cross(a, b, c)) <= EPSILON
          && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0)
        throw invalid(at, "轮廓边不能折返重叠");
      twiceArea += cross(points[0], a, b);
      for (int j = i + 2; j < count; j++) {
        if (i == 0 && j == count - 1) continue;
        if (segmentsTouch(a, b, points[j], points[(j + 1) % count]))
          throw invalid(at, "轮廓不能自交或自接触");
      }
    }
    double area = Math.abs(twiceArea) / 2;
    if (area < MIN_RING_AREA) throw invalid(at, "轮廓面积至少为1e-6");
    return new Ring(normalized, points, area);
  }

  private static double cross(double[] a, double[] b, double[] c) {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  }

  private static boolean onSegment(double[] a, double[] b, double[] p) {
    return Math.abs(cross(a, b, p)) <= EPSILON
        && p[0] >= Math.min(a[0], b[0]) - EPSILON && p[0] <= Math.max(a[0], b[0]) + EPSILON
        && p[1] >= Math.min(a[1], b[1]) - EPSILON && p[1] <= Math.max(a[1], b[1]) + EPSILON;
  }

  private static boolean opposite(double a, double b) {
    return a > EPSILON && b < -EPSILON || a < -EPSILON && b > EPSILON;
  }

  private static boolean segmentsTouch(double[] a, double[] b, double[] c, double[] d) {
    return opposite(cross(a, b, c), cross(a, b, d)) && opposite(cross(c, d, a), cross(c, d, b))
        || onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b);
  }

  private static boolean intersects(double[][] a, double[][] b) {
    for (int i = 0; i < a.length; i++) for (int j = 0; j < b.length; j++)
      if (segmentsTouch(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
    return false;
  }

  private static boolean inside(double[] p, double[][] ring) {
    boolean inside = false;
    for (int i = 0; i < ring.length; i++) {
      double[] a = ring[i], b = ring[(i + 1) % ring.length];
      if (onSegment(a, b, p)) return false;
      if ((a[1] > p[1]) != (b[1] > p[1])
          && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
  }

  private static ApiException invalid(String at, String message) {
    return ApiException.bad(at + ": " + message);
  }
}

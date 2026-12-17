package cn.digitaltart.studio;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;

/** Validation and deterministic grouping for the frozen cpu-cull-v1 contract. */
final class CullingAnalysis {
  static final String VERSION = "cpu-cull-v1";
  static final Set<String> FLAGS = Set.of("LOW_DETAIL", "LOW_SHARPNESS", "DARK", "BRIGHT",
      "CLIPPED_SHADOWS", "CLIPPED_HIGHLIGHTS", "TRANSPARENCY");
  static final String[] FIELDS = {"version", "sourceSha256", "sourcePixelHash", "width", "height",
      "sampleWidth", "sampleHeight", "dHash", "histogram", "meanLuma", "lumaStd",
      "darkFraction", "brightFraction", "sharpness", "score", "flags"};

  static JsonNode validate(JsonNode metrics, Map<String, Object> photo) {
    Json.fields(metrics, "analysis", "analysisMs", "decoderVersion", "decodeMs", "renderMs", "encodeMs", "totalMs", "peakRssBytes");
    if (metrics.has("peakRssBytes")) {
      JsonNode peak = metrics.get("peakRssBytes");
      // Supervisor reports integer RSS; worker configuration permits at most 8192 MiB.
      if (!peak.isIntegralNumber() || !peak.canConvertToLong()
          || peak.longValue() < 0 || peak.longValue() > 8L * 1024 * 1024 * 1024)
        throw ApiException.bad("peakRssBytes必须为0..8589934592的整数");
    }
    if (!"cpu-m1".equals(Json.text(metrics, "decoderVersion")))
      throw ApiException.bad("分析解码器版本无效");
    number(metrics.path("analysisMs"), 0, Double.MAX_VALUE, "analysisMs");
    for (String timing : List.of("decodeMs", "renderMs", "encodeMs", "totalMs"))
      if (metrics.has(timing)) number(metrics.get(timing), 0, Double.MAX_VALUE, timing);
    JsonNode a = metrics.path("analysis");
    Json.fields(a, FIELDS);
    if (a.size() != FIELDS.length || !VERSION.equals(Json.text(a, "version")))
      throw ApiException.bad("分析字段不完整或版本无效");
    for (String hash : List.of("sourceSha256", "sourcePixelHash"))
      if (!Json.text(a, hash).matches("[a-fA-F0-9]{64}")) throw ApiException.bad("分析hash无效: " + hash);
    if (!a.path("sourceSha256").asText().equalsIgnoreCase(Catalog.s(photo, "sha256")))
      throw ApiException.bad("分析原图hash不匹配");
    if (!Json.text(a, "dHash").matches("[a-fA-F0-9]{16}")) throw ApiException.bad("dHash无效");
    int width = Json.integer(a, "width", 0, 1, Integer.MAX_VALUE);
    int height = Json.integer(a, "height", 0, 1, Integer.MAX_VALUE);
    int sw = Json.integer(a, "sampleWidth", 0, 1, 512);
    int sh = Json.integer(a, "sampleHeight", 0, 1, 512);
    JsonNode meta = Json.read(Catalog.s(photo, "metadata_json"));
    // INGEST metadata already holds EXIF-oriented dimensions; do not rotate a second time.
    if (width != meta.path("width").asInt() || height != meta.path("height").asInt()
        || sw > width || sh > height)
      throw ApiException.bad("分析尺寸与归一后的原图不符");
    for (String metric : List.of("meanLuma", "lumaStd", "darkFraction", "brightFraction"))
      number(a.path(metric), 0, 1, metric);
    for (String metric : List.of("sharpness", "score")) number(a.path(metric), 0, 100, metric);
    if (a.path("darkFraction").asDouble() + a.path("brightFraction").asDouble() > 1 + 1e-9)
      throw ApiException.bad("暗部和高光占比之和无效");
    JsonNode histogram = a.path("histogram");
    if (!histogram.isArray() || histogram.size() != 48) throw ApiException.bad("histogram需要48维");
    for (int channel = 0; channel < 3; channel++) {
      double sum = 0;
      for (int bin = 0; bin < 16; bin++)
        sum += number(histogram.get(channel * 16 + bin), 0, 1, "histogram");
      if (Math.abs(sum - 1.0 / 3) > 1e-6) throw ApiException.bad("histogram每通道总和必须为1/3");
    }
    JsonNode flags = a.path("flags");
    if (!flags.isArray() || flags.size() > FLAGS.size()) throw ApiException.bad("flags无效");
    Set<String> seen = new HashSet<>();
    for (JsonNode flag : flags)
      if (!flag.isTextual() || !FLAGS.contains(flag.asText()) || !seen.add(flag.asText()))
        throw ApiException.bad("flags枚举无效或重复");
    return a;
  }

  static double number(JsonNode value, double min, double max, String name) {
    if (!value.isNumber() || !Double.isFinite(value.doubleValue())
        || value.doubleValue() < min || value.doubleValue() > max)
      throw ApiException.bad("分析数值无效: " + name);
    return value.doubleValue();
  }

  record Member(String photoId, int ordinal, JsonNode analysis) {}

  static String exactKey(Member m) {
    JsonNode a = m.analysis();
    return a.path("sourcePixelHash").asText().toLowerCase(Locale.ROOT)
        + ":" + a.path("width").asInt() + ":" + a.path("height").asInt();
  }

  static boolean matches(Member left, Member right) {
    if (exactKey(left).equals(exactKey(right))) return true;
    JsonNode a = left.analysis(), b = right.analysis();
    if (a.path("lumaStd").asDouble() < .02 || b.path("lumaStd").asDouble() < .02) return false;
    double ar = a.path("width").asDouble() / a.path("height").asDouble();
    double br = b.path("width").asDouble() / b.path("height").asDouble();
    if (Math.abs(ar - br) / Math.max(ar, br) > .05 + 1e-12) return false;
    long ah = Long.parseUnsignedLong(a.path("dHash").asText(), 16);
    long bh = Long.parseUnsignedLong(b.path("dHash").asText(), 16);
    if (Long.bitCount(ah ^ bh) > 8) return false;
    double distance = 0;
    for (int i = 0; i < 48; i++)
      distance += Math.abs(a.path("histogram").get(i).asDouble() - b.path("histogram").get(i).asDouble());
    return distance <= .25 + 1e-12;
  }

  static List<Map<String, Object>> groups(List<Member> members) {
    Comparator<Member> order = Comparator.comparingInt(Member::ordinal).thenComparing(Member::photoId);
    Map<String, List<Member>> atoms = new LinkedHashMap<>();
    members.stream().sorted(order).forEach(m -> atoms.computeIfAbsent(exactKey(m), k -> new ArrayList<>()).add(m));
    List<List<Member>> clusters = new ArrayList<>();
    // Build all exact atoms first. Every cross-atom pair must match before a merge.
    for (List<Member> atom : atoms.values()) {
      List<Member> target = null;
      for (List<Member> cluster : clusters)
        if (cluster.stream().allMatch(a -> atom.stream().allMatch(b -> matches(a, b)))) {
          target = cluster;
          break;
        }
      if (target == null) clusters.add(new ArrayList<>(atom));
      else target.addAll(atom);
    }
    List<Map<String, Object>> result = new ArrayList<>();
    for (List<Member> cluster : clusters) {
      cluster.sort(order);
      String kind = cluster.size() == 1 ? "SINGLE"
          : cluster.stream().map(CullingAnalysis::exactKey).distinct().count() == 1 ? "EXACT" : "SIMILAR";
      List<String> ids = cluster.stream().map(Member::photoId).toList();
      String stableId = Json.hash(kind + ":" + Json.str(ids.stream().sorted().toList()));
      Member best = cluster.stream().min(Comparator
          .comparingDouble((Member m) -> -m.analysis().path("score").asDouble()).thenComparing(order)).orElseThrow();
      result.add(Catalog.map("id", stableId, "kind", kind, "photoIds", ids,
          "recommendedPhotoId", best.photoId()));
    }
    return result;
  }
}

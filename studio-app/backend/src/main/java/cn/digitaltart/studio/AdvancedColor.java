package cn.digitaltart.studio;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.Set;

/** Optional recipe block. Presence requires a capable renderer, including disabled blocks. */
final class AdvancedColor {
  private static final String[] CHANNELS = {"master", "red", "green", "blue"};
  private static final String[] BANDS = {"red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"};
  private static void fields(JsonNode n, String... keys) {
    Json.fields(n, keys);
    if (n.size() != keys.length) throw ApiException.bad("advancedColor缺少字段");
  }
  private static double number(JsonNode n, double low, double high) {
    if (!n.isNumber() || !Double.isFinite(n.doubleValue()) || n.doubleValue() < low || n.doubleValue() > high)
      throw ApiException.bad("advancedColor数值超出范围或格式无效");
    return n.doubleValue();
  }
  private static int integer(JsonNode n, int low, int high) {
    if (!n.isIntegralNumber() || !n.canConvertToInt()) throw ApiException.bad("advancedColor须为整数");
    number(n, low, high); return n.intValue();
  }
  static JsonNode validate(JsonNode p) {
    fields(p, "version", "enabled", "curves", "hsl", "grading", "lut", "vignette", "grain", "grainSeed");
    integer(p.path("version"), 1, 1);
    if (!p.path("enabled").isBoolean()) throw ApiException.bad("advancedColor.enabled须为布尔值");
    fields(p.path("curves"), CHANNELS);
    for (String k : CHANNELS) {
      JsonNode curve = p.path("curves").path(k);
      if (!curve.isArray() || curve.size() != 5) throw ApiException.bad("曲线须有5个节点");
      for (JsonNode n : curve) number(n, 0, 1);
    }
    fields(p.path("hsl"), BANDS);
    for (JsonNode band : p.path("hsl")) {
      fields(band, "hue", "saturation", "lightness");
      for (JsonNode n : band) number(n, -1, 1);
    }
    fields(p.path("grading"), "shadows", "midtones", "highlights");
    for (JsonNode grade : p.path("grading")) {
      fields(grade, "hue", "saturation", "luminance");
      number(grade.path("hue"), 0, 360); number(grade.path("saturation"), 0, 1);
      number(grade.path("luminance"), -.25, .25);
    }
    number(p.path("vignette"), -1, 1); number(p.path("grain"), 0, 1);
    integer(p.path("grainSeed"), 0, Integer.MAX_VALUE);
    JsonNode lut = p.path("lut");
    if (!lut.isNull()) {
      fields(lut, "size", "title", "amount", "data");
      int n = integer(lut.path("size"), 2, 17);
      JsonNode title = lut.path("title");
      if (!title.isTextual() || title.textValue().codePointCount(0, title.textValue().length()) < 1
          || title.textValue().codePointCount(0, title.textValue().length()) > 80)
        throw ApiException.bad("LUT名称须为1–80个字符");
      number(lut.path("amount"), 0, 1);
      JsonNode data = lut.path("data");
      if (!data.isArray() || data.size() != n*n*n) throw ApiException.bad("LUT数据数量不符");
      for (JsonNode row : data) {
        if (!row.isArray() || row.size() != 3) throw ApiException.bad("LUT每行须为RGB三值");
        for (JsonNode v : row) number(v, 0, 1);
      }
    }
    return p.deepCopy();
  }
}

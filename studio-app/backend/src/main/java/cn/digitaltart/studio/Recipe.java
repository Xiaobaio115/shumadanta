package cn.digitaltart.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import org.springframework.stereotype.Component;

@Component
public class Recipe {
  public ObjectNode defaults(String photo, String hash, int orientation) {
    ObjectNode r =
        (ObjectNode)
            Json.read(
                """
 {"schemaVersion":2,"pipelineVersion":"dual-v2","source":{},"decode":{"profileId":"raw-linear-srgb-v1","decoderVersion":"cpu-m1"},"colorNodes":[{"id":"color-1","kind":"BASIC_COLOR","version":1,"enabled":true,"params":{"exposureEv":0,"temperatureOffset":0,"tint":0,"contrast":0,"highlights":0,"shadows":0,"saturation":0}}],"geometry":{"targets":[],"manualControlPoints":[]},"localAdjustments":[],"background":{"mode":"KEEP","foregroundMaskId":null,"backgroundBlobId":null},"detail":{"denoise":0,"clarity":0,"superResolution":{"enabled":false,"scale":2,"modelId":null}},"framing":{"crop":{"x":0,"y":0,"width":1,"height":1},"rotateQuarterTurns":0,"flipX":false,"flipY":false},"overlays":[],"modelManifest":[]}
 """);
    r.set(
        "source",
        Json.obj()
            .put("photoId", photo)
            .put("originalSha256", hash)
            .put("orientation", orientation));
    return r;
  }

  public ObjectNode normalize(JsonNode input, String photo, String hash, int orientation) {
    ObjectNode out = defaults(photo, hash, orientation);
    Json.fields(
        input,
        "schemaVersion",
        "pipelineVersion",
        "source",
        "decode",
        "colorNodes",
        "advancedColor",
        "geometry",
        "localAdjustments",
        "background",
        "detail",
        "framing",
        "overlays",
        "modelManifest");
    if (!input.path("schemaVersion").isIntegralNumber()
        || !input.path("schemaVersion").canConvertToInt()
        || input.path("schemaVersion").intValue() != 2)
      throw ApiException.bad("schemaVersion: 仅支持整数2");
    if (input.has("pipelineVersion") && !input.path("pipelineVersion").asText().equals("dual-v2"))
      throw ApiException.bad("pipelineVersion不支持");
    if (input.has("decode") && !input.get("decode").equals(out.get("decode")))
      throw ApiException.bad("decode不支持");
    if (input.has("source"))
      Json.fields(input.get("source"), "photoId", "originalSha256", "orientation");
    if (input.has("detail"))
      out.set("detail", normalizeDetail(input.get("detail"), (ObjectNode) out.get("detail")));
    if (input.has("overlays"))
      out.set("overlays", normalizeOverlays(input.get("overlays")));
    if (input.has("modelManifest") && !input.get("modelManifest").equals(out.get("modelManifest")))
      throw new ApiException(400, "UNSUPPORTED_FEATURE", "M1不支持非默认的modelManifest");
    if (input.has("geometry"))
      out.set("geometry", normalizeGeometry(input.get("geometry")));
    if (input.has("advancedColor")) out.set("advancedColor", AdvancedColor.validate(input.get("advancedColor")));
    if (input.has("colorNodes")) {
      JsonNode nodes = input.get("colorNodes");
      if (!nodes.isArray() || nodes.size() > 1) throw ApiException.bad("M1只支持一个基础调色节点");
      ArrayNode result = Json.M.createArrayNode();
      for (JsonNode n : nodes) {
        Json.fields(n, "id", "kind", "version", "enabled", "params");
        String id = Json.text(n, "id");
        if (id.length() > 100
            || !n.path("kind").asText().equals("BASIC_COLOR")
            || Json.integer(n, "version", -1, 1, 1) != 1) throw ApiException.bad("不支持的调色算子");
        ObjectNode cn =
            Json.obj()
                .put("id", id)
                .put("kind", "BASIC_COLOR")
                .put("version", 1)
                .put("enabled", Json.bool(n, "enabled", true));
        JsonNode p = n.path("params");
        Json.fields(
            p,
            "exposureEv",
            "temperatureOffset",
            "tint",
            "contrast",
            "highlights",
            "shadows",
            "saturation");
        ObjectNode params = Json.obj();
        for (String k :
            List.of(
                "exposureEv",
                "temperatureOffset",
                "tint",
                "contrast",
                "highlights",
                "shadows",
                "saturation")) {
          double max = k.equals("exposureEv") ? 5 : 1;
          params.put(k, number(p, k, 0, -max, max));
        }
        cn.set("params", params);
        result.add(cn);
      }
      out.set("colorNodes", result);
    }
    if (input.has("localAdjustments"))
      out.set("localAdjustments", normalizeLayers(input.get("localAdjustments")));
    if (input.has("background"))
      out.set("background", normalizeBackground(input.get("background"), out.get("localAdjustments")));
    if (input.has("framing")) {
      JsonNode f = input.get("framing");
      Json.fields(f, "crop", "rotateQuarterTurns", "flipX", "flipY");
      ObjectNode framing = ((ObjectNode) out.get("framing")).deepCopy();
      framing.put("rotateQuarterTurns", Json.integer(f, "rotateQuarterTurns", 0, 0, 3));
      framing.put("flipX", Json.bool(f, "flipX", false));
      framing.put("flipY", Json.bool(f, "flipY", false));
      if (f.has("crop")) {
        JsonNode c = f.get("crop");
        Json.fields(c, "x", "y", "width", "height");
        double x = number(c, "x", 0, 0, 1),
            y = number(c, "y", 0, 0, 1),
            w = number(c, "width", 1, 0, 1),
            h = number(c, "height", 1, 0, 1);
        if (w <= 0 || h <= 0 || x + w > 1.0000000001 || y + h > 1.0000000001)
          throw ApiException.bad("裁剪范围越界");
        framing.set("crop", Json.obj().put("x", x).put("y", y).put("width", w).put("height", h));
      }
      out.set("framing", framing);
    }
    return out;
  }

  private ObjectNode normalizeDetail(JsonNode detail, ObjectNode defaults) {
    optionalFields(detail, "detail", "denoise", "clarity", "clarityMethod", "colorDenoise", "superResolution");
    ObjectNode normalized = defaults.deepCopy();
    for (String key : List.of("denoise", "clarity")) {
      if (detail.has(key)) {
        double value = requiredNumber(detail, key, 0, 1, "detail");
        // Preserve legacy canonical bytes (integer zero), including partial defaults and -0.0.
        if (value != 0) normalized.put(key, value);
      }
    }
    if (detail.has("clarityMethod")) {
      JsonNode method = detail.get("clarityMethod");
      if (!method.isTextual() || !"CLARITY_PROTECTED_V1".equals(method.asText()))
        throw invalid("detail.clarityMethod", "不支持的清晰度方式");
      normalized.put("clarityMethod", "CLARITY_PROTECTED_V1");
    }
    if (detail.has("colorDenoise")) {
      JsonNode color = detail.get("colorDenoise");
      String at = "detail.colorDenoise";
      optionalFields(color, at, "method", "amount");
      if (!color.path("method").isTextual() || !color.path("method").asText().equals("CHROMA_LOCAL_V1"))
        throw invalid(at + ".method", "不支持的彩色降噪方式");
      double amount = requiredNumber(color, "amount", 0, 1, at);
      ObjectNode option = Json.obj().put("method", "CHROMA_LOCAL_V1");
      if (amount == 0) option.put("amount", 0); else option.put("amount", amount);
      normalized.set("colorDenoise", option);
    }
    if (detail.has("superResolution")) {
      JsonNode sr = detail.get("superResolution");
      String at = "detail.superResolution";
      optionalFields(sr, at, "enabled", "scale", "modelId");
      boolean enabled = sr.has("enabled") && requiredBool(sr, "enabled", at);
      if (sr.has("scale")) requiredNumber(sr, "scale", 2, 2, at);
      if (enabled) {
        if (!sr.path("modelId").isTextual() || !sr.path("modelId").asText().equals("fsrcnn-x2-v1"))
          throw invalid(at + ".modelId", "2×超分需要fsrcnn-x2-v1模型");
        ((ObjectNode) normalized.get("superResolution")).put("enabled", true).put("modelId", "fsrcnn-x2-v1");
      } else if (sr.has("modelId") && !sr.get("modelId").isNull())
        throw invalid(at + ".modelId", "关闭时必须为null");
    }
    return normalized;
  }

  private ArrayNode normalizeOverlays(JsonNode overlays) {
    if (!overlays.isArray() || overlays.size() > 16)
      throw invalid("overlays", "需要数组，最多16层");
    ArrayNode normalized = Json.M.createArrayNode();
    Set<String> ids = new HashSet<>();
    for (int i = 0; i < overlays.size(); i++) {
      String at = "overlays[" + i + "]";
      JsonNode overlay = overlays.get(i);
      String kind = requiredText(overlay, "kind", at);
      if (kind.equals("TEXT"))
        exactFields(overlay, at, "id", "kind", "version", "enabled", "x", "y", "size",
            "rotation", "opacity", "color", "text", "font");
      else if (kind.equals("STICKER"))
        exactFields(overlay, at, "id", "kind", "version", "enabled", "x", "y", "size",
            "rotation", "opacity", "color", "shape");
      else throw invalid(at + ".kind", "仅支持TEXT/STICKER");
      String id = requiredText(overlay, "id", at);
      if (id.codePointCount(0, id.length()) > 100) throw invalid(at + ".id", "最多100Unicode码点");
      if (!ids.add(id)) throw invalid(at + ".id", "覆盖物ID重复");
      versionOne(overlay, at);
      ObjectNode result = Json.obj().put("id", id).put("kind", kind).put("version", 1)
          .put("enabled", requiredBool(overlay, "enabled", at))
          .put("x", requiredNumber(overlay, "x", 0, 1, at))
          .put("y", requiredNumber(overlay, "y", 0, 1, at))
          .put("size", requiredNumber(overlay, "size", .05, 1, at))
          .put("rotation", requiredNumber(overlay, "rotation", -180, 180, at))
          .put("opacity", requiredNumber(overlay, "opacity", 0, 1, at))
          .put("color", requiredColor(overlay, at));
      if (kind.equals("TEXT")) {
        String text = requiredText(overlay, "text", at);
        if (text.codePointCount(0, text.length()) > 80) throw invalid(at + ".text", "最多80Unicode码点");
        // Match the worker contract: only LF counts; a trailing LF creates an empty line.
        if (text.chars().filter(c -> c == '\n').count() > 2)
          throw invalid(at + ".text", "最多3行");
        if (!requiredText(overlay, "font", at).equals("SYSTEM_SANS"))
          throw invalid(at + ".font", "仅支持SYSTEM_SANS");
        result.put("text", text).put("font", "SYSTEM_SANS");
      } else {
        String shape = requiredText(overlay, "shape", at);
        if (!Set.of("STAR", "HEART", "CIRCLE", "RING").contains(shape))
          throw invalid(at + ".shape", "仅支持STAR/HEART/CIRCLE/RING");
        result.put("shape", shape);
      }
      normalized.add(result);
    }
    return normalized;
  }

  private String requiredColor(JsonNode node, String at) {
    String color = requiredText(node, "color", at);
    if (!color.matches("#[0-9a-fA-F]{6}")) throw invalid(at + ".color", "需要#加6位十六进制颜色");
    return color.toUpperCase(Locale.ROOT);
  }

  private void optionalFields(JsonNode node, String at, String... keys) {
    if (node == null || !node.isObject()) throw invalid(at, "需要JSON对象");
    Set<String> allowed = Set.of(keys);
    node.fieldNames().forEachRemaining(key -> {
      if (!allowed.contains(key)) throw invalid(at + "." + key, "不支持字段");
    });
  }

  static boolean requiresParametricReshape(JsonNode recipe) {
    JsonNode targets = recipe.path("geometry").path("targets");
    return targets.isArray() && !targets.isEmpty();
  }

  private void validateGeometryTargets(JsonNode targets) {
    String at = "geometry.targets";
    if (targets.size() > 32) throw invalid(at, "最多32个参数目标");
    Map<String,Integer> counts = Map.ofEntries(
        Map.entry("FACE_WIDTH",2),Map.entry("JAW_WIDTH",2),Map.entry("CHIN_LENGTH",2),
        Map.entry("EYE_WIDTH",4),Map.entry("EYE_HEIGHT",4),Map.entry("NOSE_WIDTH",2),Map.entry("LIP_WIDTH",2),
        Map.entry("SHOULDERS",2),Map.entry("WAIST",2),Map.entry("HIPS",2),Map.entry("LIMB",2));
    Set<String> ids = new HashSet<>(); Set<List<String>> groups = new HashSet<>();
    for (JsonNode t : targets) {
      if (!t.isObject() || !"PAIRED_RESHAPE".equals(t.path("kind").asText()))
        throw new ApiException(400, "UNSUPPORTED_FEATURE", at + ": 不支持此参数目标类型");
      exactFields(t, at, "id", "kind", "version", "enabled", "groupId", "feature", "anchors", "amount");
      String id = requiredText(t, "id", at), group = requiredText(t, "groupId", at), feature = requiredText(t, "feature", at);
      if (id.codePointCount(0,id.length())>100 || group.codePointCount(0,group.length())>100 || !ids.add(id))
        throw invalid(at, "目标标识须唯一且最多100字符");
      if (!counts.containsKey(feature) || !groups.add(List.of(group,feature))) throw invalid(at, "未知或同组重复参数");
      versionOne(t, at); requiredBool(t, "enabled", at); requiredNumber(t, "amount", -1, 1, at);
      JsonNode anchors = t.get("anchors");
      if (!anchors.isArray() || anchors.size()!=counts.get(feature)) throw invalid(at, "锚点数量无效");
      for (JsonNode a : anchors) {
        if (!a.isArray() || a.size()!=2) throw invalid(at, "锚点须为二维坐标");
        for (JsonNode n : a) if (!n.isNumber() || !Double.isFinite(n.asDouble()) || n.asDouble()<0 || n.asDouble()>1)
          throw invalid(at, "锚点须为0–1有限数字");
      }
      for (int i=0; i<anchors.size(); i+=2)
        if (Math.hypot(anchors.get(i+1).get(0).asDouble()-anchors.get(i).get(0).asDouble(),
            anchors.get(i+1).get(1).asDouble()-anchors.get(i).get(1).asDouble())<1e-5)
          throw invalid(at, "锚点不能重合");
    }
  }

  private ObjectNode normalizeGeometry(JsonNode geometry) {
    String base = "geometry";
    exactFields(geometry, base, "targets", "manualControlPoints");
    JsonNode targets = geometry.get("targets");
    if (!targets.isArray()) throw invalid(base + ".targets", "需要数组");
    validateGeometryTargets(targets);
    JsonNode points = geometry.get("manualControlPoints");
    String pointsAt = base + ".manualControlPoints";
    if (!points.isArray() || points.size() > 16) throw invalid(pointsAt, "需要数组，最多16项");
    ArrayNode normalized = Json.M.createArrayNode();
    Set<String> ids = new HashSet<>();
    for (int i = 0; i < points.size(); i++) {
      String at = pointsAt + "[" + i + "]";
      JsonNode point = points.get(i);
      exactFields(point, at, "id", "kind", "version", "enabled", "x", "y", "dx", "dy", "radius", "strength");
      String id = requiredText(point, "id", at);
      if (id.codePointCount(0, id.length()) > 100) throw invalid(at + ".id", "最多100字符");
      if (!ids.add(id)) throw invalid(at + ".id", "控制点ID重复");
      if (!requiredText(point, "kind", at).equals("TRANSLATE"))
        throw invalid(at + ".kind", "仅支持TRANSLATE");
      versionOne(point, at);
      boolean enabled = requiredBool(point, "enabled", at);
      double x = requiredNumber(point, "x", 0, 1, at), y = requiredNumber(point, "y", 0, 1, at),
          dx = requiredNumber(point, "dx", -.15, .15, at), dy = requiredNumber(point, "dy", -.15, .15, at),
          radius = requiredNumber(point, "radius", .02, .5, at),
          strength = requiredNumber(point, "strength", 0, 1, at);
      // Validate the stored displacement even for disabled or zero-strength points; never clamp it.
      if (Math.hypot(dx, dy) > Math.min(radius / 2, .15) + 1e-12)
        throw invalid(at, "位移长度hypot(dx,dy)不得超过min(radius/2,0.15)+1e-12");
      normalized.add(Json.obj().put("id", id).put("kind", "TRANSLATE").put("version", 1)
          .put("enabled", enabled).put("x", x).put("y", y).put("dx", dx).put("dy", dy)
          .put("radius", radius).put("strength", strength));
    }
    ObjectNode result = Json.obj();
    result.set("targets", targets.deepCopy());
    result.set("manualControlPoints", normalized);
    return result;
  }

  private static final Set<String> ALPHA_CLASSES =
      Set.of("HAIR", "BODY_SKIN", "FACE_SKIN", "CLOTHES", "ACCESSORY");

  private static final String[] COLOR_PARAMS = {
    "exposureEv", "temperatureOffset", "tint", "contrast", "highlights", "shadows", "saturation"
  };

  private ArrayNode normalizeLayers(JsonNode layers) {
    String base = "localAdjustments";
    if (!layers.isArray() || layers.size() > 8) throw invalid(base, "需要数组，最多8层");
    ArrayNode result = Json.M.createArrayNode();
    Set<String> ids = new HashSet<>();
    int totalPoints = 0;
    for (int i = 0; i < layers.size(); i++) {
      String at = base + "[" + i + "]";
      JsonNode layer = layers.get(i);
      String kind = requiredText(layer, "kind", at);
      if (!Set.of("LOCAL_EXPOSURE", "LOCAL_COLOR", "LOCAL_RETOUCH", "LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL").contains(kind))
        throw invalid(at + ".kind", "仅支持LOCAL_EXPOSURE/LOCAL_COLOR/LOCAL_RETOUCH/LOCAL_TINT/LOCAL_BLUR/LOCAL_HEAL");
      exactFields(layer, at, "id", "kind", "version", "enabled",
          kind.equals("LOCAL_EXPOSURE") ? "exposureEv" : "params", "mask");
      String id = requiredText(layer, "id", at);
      if (id.codePointCount(0, id.length()) > 100) throw invalid(at + ".id", "最多100字符");
      if (!ids.add(id)) throw invalid(at + ".id", "蒙版ID重复");
      versionOne(layer, at);
      ObjectNode normalized = Json.obj().put("id", id).put("kind", kind).put("version", 1)
          .put("enabled", requiredBool(layer, "enabled", at));
      if (kind.equals("LOCAL_EXPOSURE")) {
        normalized.put("exposureEv", requiredNumber(layer, "exposureEv", -5, 5, at));
      } else if (kind.equals("LOCAL_TINT")) {
        JsonNode params = layer.get("params");
        String paramsAt = at + ".params";
        exactFields(params, paramsAt, "color", "amount", "preserveLuminance");
        normalized.set("params", Json.obj()
            .put("color", requiredColor(params, paramsAt))
            .put("amount", requiredNumber(params, "amount", 0, 1, paramsAt))
            .put("preserveLuminance", requiredBool(params, "preserveLuminance", paramsAt)));
      } else if (kind.equals("LOCAL_BLUR")) {
        JsonNode params = layer.get("params");
        String paramsAt = at + ".params";
        exactFields(params, paramsAt, "amount", "radius");
        normalized.set("params", Json.obj()
            .put("amount", requiredNumber(params, "amount", 0, 1, paramsAt))
            .put("radius", requiredNumber(params, "radius", .001, .03, paramsAt)));
      } else if (kind.equals("LOCAL_HEAL")) {
        JsonNode params = layer.get("params");
        String paramsAt = at + ".params";
        boolean hasMethod = params != null && params.has("method");
        if (hasMethod) exactFields(params, paramsAt, "amount", "sourceOffsetX", "sourceOffsetY", "method");
        else exactFields(params, paramsAt, "amount", "sourceOffsetX", "sourceOffsetY");
        ObjectNode repairParams = Json.obj()
            .put("amount", requiredNumber(params, "amount", 0, 1, paramsAt))
            .put("sourceOffsetX", requiredNumber(params, "sourceOffsetX", -1, 1, paramsAt))
            .put("sourceOffsetY", requiredNumber(params, "sourceOffsetY", -1, 1, paramsAt));
        if (hasMethod) {
          String method = requiredText(params, "method", paramsAt);
          if (!Set.of("TEXTURE_V1", "BOUNDARY_V1", "TEXTURE_V2", "BOUNDARY_V2").contains(method))
            throw invalid(paramsAt + ".method", "不支持的修补融合方式");
          repairParams.put("method", method);
        }
        normalized.set("params", repairParams);
      } else if (kind.equals("LOCAL_RETOUCH")) {
        JsonNode params = layer.get("params");
        String paramsAt = at + ".params";
        boolean hasSkinRange = params != null && params.has("skinRange");
        boolean hasShared = params != null && params.has("sharedProtection");
        java.util.List<String> keys = new java.util.ArrayList<>(java.util.List.of("amount", "radius", "detailProtection"));
        if (hasSkinRange) keys.add("skinRange");
        if (hasShared) keys.add("sharedProtection");
        exactFields(params, paramsAt, keys.toArray(String[]::new));
        ObjectNode normalizedParams = Json.obj()
            .put("amount", requiredNumber(params, "amount", 0, 1, paramsAt))
            .put("radius", requiredNumber(params, "radius", .001, .03, paramsAt))
            .put("detailProtection", requiredNumber(params, "detailProtection", 0, 1, paramsAt));
        if (hasShared) {
          JsonNode shared = params.get("sharedProtection");
          String sharedAt = paramsAt + ".sharedProtection";
          exactFields(shared, sharedAt, "version", "enabled");
          versionOne(shared, sharedAt);
          normalizedParams.set("sharedProtection", Json.obj().put("version", 1)
              .put("enabled", requiredBool(shared, "enabled", sharedAt)));
        }
        if (hasSkinRange) normalizedParams.set("skinRange", normalizeSkinRange(params.get("skinRange"), paramsAt + ".skinRange"));
        normalized.set("params", normalizedParams);
      } else {
        JsonNode params = layer.get("params");
        exactFields(params, at + ".params", COLOR_PARAMS);
        ObjectNode normalizedParams = Json.obj();
        for (String key : COLOR_PARAMS) {
          double max = key.equals("exposureEv") ? 5 : 1;
          normalizedParams.put(key, requiredNumber(params, key, -max, max, at + ".params"));
        }
        normalized.set("params", normalizedParams);
      }
      ObjectNode mask = normalizeMask(layer.get("mask"), at + ".mask");
      if (mask.has("strokes")) {
        for (JsonNode stroke : mask.get("strokes")) totalPoints += stroke.get("points").size();
        if (totalPoints > 8192) throw invalid(at + ".mask.strokes", "配方画笔总点数最多8192");
      } else if (mask.path("kind").asText().equals("POLYGON")) {
        totalPoints += mask.get("points").size();
        for (JsonNode hole : mask.path("holes")) totalPoints += hole.size();
        if (totalPoints > 8192) throw invalid(at + ".mask.points", "配方选区总点数最多8192");
      }
      normalized.set("mask", mask);
      result.add(normalized);
    }
    return result;
  }

  private ObjectNode normalizeMask(JsonNode mask, String at) {
    String kind = requiredText(mask, "kind", at);
    if (kind.equals("BRUSH")) return normalizeBrush(mask, at);
    if (kind.equals("POLYGON")) return normalizePolygon(mask, at);
    if (kind.equals("ALPHA")) return normalizeAlpha(mask, at);
    if (!Set.of("RADIAL", "LINEAR", "PROTECTED_RADIAL").contains(kind))
      throw new ApiException(400, "UNSUPPORTED_FEATURE", at + ".kind: 仅支持RADIAL/LINEAR/BRUSH/POLYGON/PROTECTED_RADIAL");
    boolean protectedRadial = kind.equals("PROTECTED_RADIAL");
    if (protectedRadial) {
      exactFields(mask, at, "kind", "version", "x1", "y1", "x2", "y2", "feather", "inverted", "protection", "features");
      versionOne(mask, at);
    } else exactFields(mask, at, "kind", "x1", "y1", "x2", "y2", "feather", "inverted");
    double x1 = requiredNumber(mask, "x1", 0, 1, at), y1 = requiredNumber(mask, "y1", 0, 1, at),
        x2 = requiredNumber(mask, "x2", 0, 1, at), y2 = requiredNumber(mask, "y2", 0, 1, at);
    if (kind.equals("RADIAL") || protectedRadial) {
      if (x2-x1 < .01-1e-12 || y2-y1 < .01-1e-12) throw invalid(at, "椭圆范围过小");
    } else if (Math.hypot(x2-x1, y2-y1) < .01-1e-12) throw invalid(at, "渐变距离过小");
    ObjectNode normalized = Json.obj().put("kind", kind).put("x1", x1).put("y1", y1).put("x2", x2).put("y2", y2)
        .put("feather", requiredNumber(mask, "feather", 0, 1, at))
        .put("inverted", requiredBool(mask, "inverted", at));
    if (protectedRadial) {
      normalized.put("version", 1).put("protection", requiredNumber(mask, "protection", 0, 1, at));
      normalized.set("features", normalizeProtectedFeatures(mask.get("features"), at + ".features"));
    }
    return normalized;
  }

  /** Model-produced subject/hair matte: real semantic alpha, never geometry. */
  private ObjectNode normalizeAlpha(JsonNode mask, String at) {
    boolean affine = mask.path("version").isIntegralNumber() && mask.path("version").canConvertToInt() && mask.path("version").intValue() == 4;
    boolean moved = affine || (mask.path("version").isIntegralNumber() && mask.path("version").canConvertToInt() && mask.path("version").intValue() == 3);
    boolean refined = moved || (mask.path("version").isIntegralNumber() && mask.path("version").canConvertToInt() && mask.path("version").intValue() == 2);
    if (affine) exactFields(mask, at, "kind", "version", "inverted", "feather", "classes", "strokes", "offsetX", "offsetY", "scale", "rotation");
    else if (moved) exactFields(mask, at, "kind", "version", "inverted", "feather", "classes", "strokes", "offsetX", "offsetY");
    else if (refined) exactFields(mask, at, "kind", "version", "inverted", "feather", "classes", "strokes");
    else {
      exactFields(mask, at, "kind", "version", "inverted", "feather", "classes");
      versionOne(mask, at);
    }
    JsonNode classes = mask.get("classes");
    if (classes == null || !classes.isArray())
      throw invalid(at + ".classes", "需要类别数组");
    if (classes.size() > ALPHA_CLASSES.size())
      throw invalid(at + ".classes", "最多 5 个类别");
    ArrayNode normalizedClasses = Json.M.createArrayNode();
    Set<String> seen = new LinkedHashSet<>();
    for (int i = 0; i < classes.size(); i++) {
      JsonNode item = classes.get(i);
      String itemAt = at + ".classes[" + i + "]";
      if (item == null || !item.isTextual()) throw invalid(itemAt, "需要字符串");
      String name = item.textValue().trim().toUpperCase(Locale.ROOT);
      if (!ALPHA_CLASSES.contains(name))
        throw invalid(itemAt, "仅支持HAIR/BODY_SKIN/FACE_SKIN/CLOTHES/ACCESSORY");
      if (seen.add(name)) normalizedClasses.add(name);
    }
    ObjectNode normalized = Json.obj().put("kind", "ALPHA").put("version", affine ? 4 : moved ? 3 : refined ? 2 : 1)
        .put("inverted", requiredBool(mask, "inverted", at))
        .put("feather", requiredNumber(mask, "feather", 0, .05, at));
    normalized.set("classes", normalizedClasses);
    if (moved) {
      normalized.put("offsetX", requiredNumber(mask, "offsetX", -1, 1, at));
      normalized.put("offsetY", requiredNumber(mask, "offsetY", -1, 1, at));
    }
    if (affine) {
      normalized.put("scale", requiredNumber(mask, "scale", .25, 4, at));
      normalized.put("rotation", requiredNumber(mask, "rotation", -180, 180, at));
    }
    if (refined) {
      ObjectNode brush = Json.obj().put("kind", "BRUSH").put("version", 1).put("inverted", false);
      brush.set("strokes", mask.get("strokes"));
      normalized.set("strokes", normalizeBrush(brush, at, affine ? -1e9 : moved ? -1 : 0, affine ? 1e9 : moved ? 2 : 1, affine ? .0000025 : .00001, affine ? 2 : .5).get("strokes"));
    }
    return normalized;
  }

  /** Closed lasso selection: 3..256 normalized vertices, non-degenerate area. */
  private ObjectNode normalizePolygon(JsonNode mask, String at) {
    if (mask.path("version").isIntegralNumber() && mask.path("version").canConvertToInt()
        && mask.path("version").intValue() == 2) {
      exactFields(mask, at, "kind", "version", "inverted", "feather", "points", "holes");
      PolygonGeometry.Polygon polygon = PolygonGeometry.normalize(mask.get("points"), mask.get("holes"), at);
      ObjectNode result = Json.obj().put("kind", "POLYGON").put("version", 2)
          .put("inverted", requiredBool(mask, "inverted", at))
          .put("feather", requiredNumber(mask, "feather", 0, .05, at));
      result.set("points", polygon.points());
      result.set("holes", polygon.holes());
      return result;
    }
    exactFields(mask, at, "kind", "version", "inverted", "feather", "points");
    versionOne(mask, at);
    JsonNode points = mask.get("points");
    if (!points.isArray() || points.size() < 3 || points.size() > 256)
      throw invalid(at + ".points", "需要3–256个顶点");
    ArrayNode normalized = Json.M.createArrayNode();
    double firstX = 0, firstY = 0, prevX = 0, prevY = 0, twiceArea = 0;
    for (int i = 0; i < points.size(); i++) {
      String pointAt = at + ".points[" + i + "]";
      JsonNode point = points.get(i);
      if (!point.isArray() || point.size() != 2) throw invalid(pointAt, "需要[x,y]二元数组");
      double x = finiteNumber(point.get(0), 0, 1, pointAt + "[0]");
      double y = finiteNumber(point.get(1), 0, 1, pointAt + "[1]");
      normalized.add(Json.M.createArrayNode().add(x).add(y));
      if (i == 0) {
        firstX = x;
        firstY = y;
      } else {
        twiceArea += prevX * y - x * prevY;
      }
      prevX = x;
      prevY = y;
    }
    twiceArea += prevX * firstY - firstX * prevY;
    if (Math.abs(twiceArea) / 2 < 1e-6) throw invalid(at + ".points", "选区面积过小");
    ObjectNode result = Json.obj().put("kind", "POLYGON").put("version", 1)
        .put("inverted", requiredBool(mask, "inverted", at))
        .put("feather", requiredNumber(mask, "feather", 0, .05, at));
    result.set("points", normalized);
    return result;
  }

  private ArrayNode normalizeProtectedFeatures(JsonNode features, String at) {
    if (!features.isArray() || features.size() != 3) throw invalid(at, "必须为3项数组，顺序为eye-1/eye-2/mouth");
    ArrayNode normalized = Json.M.createArrayNode();
    List<String> ids = List.of("eye-1", "eye-2", "mouth");
    for (int i = 0; i < ids.size(); i++) {
      JsonNode feature = features.get(i);
      String itemAt = at + "[" + i + "]";
      exactFields(feature, itemAt, "id", "x", "y", "rx", "ry", "angle", "enabled");
      String id = requiredText(feature, "id", itemAt);
      if (!ids.get(i).equals(id)) throw invalid(itemAt + ".id", "必须为" + ids.get(i));
      normalized.add(Json.obj().put("id", id)
          .put("x", requiredNumber(feature, "x", 0, 1, itemAt))
          .put("y", requiredNumber(feature, "y", 0, 1, itemAt))
          .put("rx", requiredNumber(feature, "rx", .01, 1, itemAt))
          .put("ry", requiredNumber(feature, "ry", .01, 1, itemAt))
          .put("angle", requiredNumber(feature, "angle", -180, 180, itemAt))
          .put("enabled", requiredBool(feature, "enabled", itemAt)));
    }
    return normalized;
  }

  private ObjectNode normalizeSkinRange(JsonNode range, String at) {
    exactFields(range, at, "version", "enabled", "sampleX", "sampleY", "tolerance", "softness");
    versionOne(range, at);
    return Json.obj().put("version", 1).put("enabled", requiredBool(range, "enabled", at))
        .put("sampleX", requiredNumber(range, "sampleX", 0, 1, at))
        .put("sampleY", requiredNumber(range, "sampleY", 0, 1, at))
        .put("tolerance", requiredNumber(range, "tolerance", .01, .3, at))
        .put("softness", requiredNumber(range, "softness", .05, 1, at));
  }

  static boolean requiresProtectedClarity(JsonNode recipe) {
    JsonNode detail = recipe.path("detail");
    return detail.path("clarity").asDouble(0) > 0
        && "CLARITY_PROTECTED_V1".equals(detail.path("clarityMethod").asText());
  }

  static boolean requiresColorDenoise(JsonNode recipe) {
    return recipe.path("detail").has("colorDenoise");
  }

  static boolean requiresSuperResolution(JsonNode recipe) {
    return recipe.path("detail").path("superResolution").path("enabled").asBoolean(false);
  }

  static boolean requiresSharedFaceProtection(JsonNode recipe) {
    for (JsonNode layer : recipe.path("localAdjustments"))
      if ("LOCAL_RETOUCH".equals(layer.path("kind").asText()) && layer.path("params").has("sharedProtection")) return true;
    return false;
  }

  static boolean requiresSkinRange(JsonNode recipe) {
    // Presence declares the contract even for disabled ranges/layers and zero amount.
    for (JsonNode layer : recipe.path("localAdjustments"))
      if ("LOCAL_RETOUCH".equals(layer.path("kind").asText()) && layer.path("params").has("skinRange")) return true;
    return false;
  }

  static boolean requiresMaskRefine(JsonNode recipe) {
    for (JsonNode layer : recipe.path("localAdjustments"))
      if ("ALPHA".equals(layer.path("mask").path("kind").asText())
          && layer.path("mask").path("version").asInt() >= 2) return true;
    return false;
  }

  static boolean requiresFineMaskRefine(JsonNode recipe) {
    for (JsonNode layer : recipe.path("localAdjustments")) {
      JsonNode mask = layer.path("mask");
      if (!"ALPHA".equals(mask.path("kind").asText())) continue;
      double legacyMinimum = mask.path("version").asInt() == 4 ? .0005 : .002;
      for (JsonNode stroke : mask.path("strokes"))
        if (stroke.path("radius").asDouble() < legacyMinimum) return true;
    }
    return false;
  }

  static boolean requiresMaskTransform(JsonNode recipe) {
    for (JsonNode layer : recipe.path("localAdjustments"))
      if ("ALPHA".equals(layer.path("mask").path("kind").asText())
          && layer.path("mask").path("version").asInt() >= 3) return true;
    return false;
  }

  static boolean requiresMaskAffine(JsonNode recipe) {
    for (JsonNode layer : recipe.path("localAdjustments"))
      if ("ALPHA".equals(layer.path("mask").path("kind").asText())
          && layer.path("mask").path("version").asInt() == 4) return true;
    return false;
  }

  static boolean requiresSubjectSegment(JsonNode recipe) {
    // Disabled layers and background references still carry the ALPHA contract.
    for (JsonNode layer : recipe.path("localAdjustments"))
      if ("ALPHA".equals(layer.path("mask").path("kind").asText())) return true;
    return false;
  }

  static boolean requiresFaceProtection(JsonNode recipe) {
    // Disabled layers and background references still carry the versioned mask contract.
    for (JsonNode layer : recipe.path("localAdjustments"))
      if ("PROTECTED_RADIAL".equals(layer.path("mask").path("kind").asText())) return true;
    return false;
  }

  private ObjectNode normalizeBrush(JsonNode mask, String at) {
    return normalizeBrush(mask, at, 0, 1);
  }

  private ObjectNode normalizeBrush(JsonNode mask, String at, double pointMin, double pointMax) {
    return normalizeBrush(mask, at, pointMin, pointMax, .002, .5);
  }

  private ObjectNode normalizeBrush(JsonNode mask, String at, double pointMin, double pointMax, double radiusMin, double radiusMax) {
    exactFields(mask, at, "kind", "version", "inverted", "strokes");
    versionOne(mask, at);
    boolean inverted = requiredBool(mask, "inverted", at);
    JsonNode strokes = mask.get("strokes");
    if (!strokes.isArray() || strokes.size() > 64)
      throw invalid(at + ".strokes", "需要数组，最多64条笔画");
    ArrayNode normalized = Json.M.createArrayNode();
    int totalPoints = 0;
    for (int i = 0; i < strokes.size(); i++) {
      String strokeAt = at + ".strokes[" + i + "]";
      JsonNode stroke = strokes.get(i);
      exactFields(stroke, strokeAt, "mode", "radius", "hardness", "opacity", "points");
      String mode = requiredText(stroke, "mode", strokeAt);
      if (!Set.of("ADD", "ERASE").contains(mode)) throw invalid(strokeAt + ".mode", "仅支持ADD/ERASE");
      ObjectNode s = Json.obj().put("mode", mode)
          .put("radius", requiredNumber(stroke, "radius", radiusMin, radiusMax, strokeAt))
          .put("hardness", requiredNumber(stroke, "hardness", 0, 1, strokeAt))
          .put("opacity", requiredNumber(stroke, "opacity", 0, 1, strokeAt));
      JsonNode points = stroke.get("points");
      if (!points.isArray() || points.isEmpty() || points.size() > 256)
        throw invalid(strokeAt + ".points", "需要1–256个坐标点");
      totalPoints += points.size();
      if (totalPoints > 2048) throw invalid(strokeAt + ".points", "每蒙版总点数最多2048");
      ArrayNode normalizedPoints = Json.M.createArrayNode();
      for (int j = 0; j < points.size(); j++) {
        String pointAt = strokeAt + ".points[" + j + "]";
        JsonNode point = points.get(j);
        if (!point.isArray() || point.size() != 2) throw invalid(pointAt, "需要[x,y]二元数组");
        normalizedPoints.add(Json.M.createArrayNode()
            .add(finiteNumber(point.get(0), pointMin, pointMax, pointAt + "[0]"))
            .add(finiteNumber(point.get(1), pointMin, pointMax, pointAt + "[1]")));
      }
      s.set("points", normalizedPoints);
      normalized.add(s);
    }
    ObjectNode result = Json.obj().put("kind", "BRUSH").put("version", 1).put("inverted", inverted);
    result.set("strokes", normalized);
    return result;
  }

  private ObjectNode normalizeBackground(JsonNode background, JsonNode layers) {
    String at = "background";
    String mode = requiredText(background, "mode", at);
    if (!Set.of("KEEP", "TRANSPARENT", "SOLID", "IMAGE").contains(mode))
      throw invalid(at + ".mode", "仅支持KEEP/TRANSPARENT/SOLID/IMAGE");
    if (mode.equals("SOLID"))
      exactFields(background, at, "mode", "foregroundMaskId", "backgroundBlobId", "color");
    else if (mode.equals("IMAGE")) exactFields(background, at, "mode", "foregroundMaskId", "backgroundBlobId", "positionX", "positionY");
    else exactFields(background, at, "mode", "foregroundMaskId", "backgroundBlobId");
    if (!mode.equals("IMAGE") && !background.get("backgroundBlobId").isNull())
      throw invalid(at + ".backgroundBlobId", "必须为null");
    ObjectNode normalized = Json.obj().put("mode", mode);
    if (mode.equals("KEEP")) {
      if (!background.get("foregroundMaskId").isNull())
        throw invalid(at + ".foregroundMaskId", "KEEP模式必须为null");
      normalized.putNull("foregroundMaskId");
    } else {
      String id = requiredText(background, "foregroundMaskId", at);
      boolean exists = false;
      for (JsonNode layer : layers) if (layer.get("id").asText().equals(id)) exists = true;
      if (!exists) throw invalid(at + ".foregroundMaskId", "必须引用当前配方存在的蒙版ID");
      normalized.put("foregroundMaskId", id);
    }
    if (mode.equals("IMAGE")) {
      String blob = requiredText(background, "backgroundBlobId", at);
      if (!blob.matches("[A-Za-z0-9_-]{1,100}")) throw invalid(at + ".backgroundBlobId", "需要资源ID");
      normalized.put("backgroundBlobId", blob)
          .put("positionX", requiredNumber(background, "positionX", 0, 1, at))
          .put("positionY", requiredNumber(background, "positionY", 0, 1, at));
    } else normalized.putNull("backgroundBlobId");
    if (mode.equals("SOLID")) {
      String color = requiredText(background, "color", at);
      if (!color.matches("#[0-9a-fA-F]{6}")) throw invalid(at + ".color", "需要#加6位十六进制颜色");
      normalized.put("color", color.toUpperCase(Locale.ROOT));
    }
    return normalized;
  }

  private void exactFields(JsonNode node, String at, String... keys) {
    if (node == null || !node.isObject()) throw invalid(at, "需要JSON对象");
    Set<String> allowed = Set.of(keys);
    node.fieldNames().forEachRemaining(key -> {
      if (!allowed.contains(key)) throw invalid(at + "." + key, "不支持字段");
    });
    for (String key : keys) if (!node.has(key)) throw invalid(at + "." + key, "缺少字段");
  }

  private String requiredText(JsonNode node, String key, String at) {
    if (node == null || !node.isObject()) throw invalid(at, "需要JSON对象");
    JsonNode value = node.get(key);
    if (value == null || !value.isTextual()
        || value.textValue().codePoints().allMatch(c -> Character.isWhitespace(c) || Character.isSpaceChar(c) || c == 0x85))
      throw invalid(at + "." + key, "需要非空字符串");
    return value.textValue();
  }

  private void versionOne(JsonNode node, String at) {
    JsonNode version = node.get("version");
    if (version == null || !version.isIntegralNumber() || !version.canConvertToInt() || version.intValue() != 1)
      throw invalid(at + ".version", "必须为整数1");
  }

  private boolean requiredBool(JsonNode node, String key, String at) {
    JsonNode value = node.get(key);
    if (value == null || !value.isBoolean()) throw invalid(at + "." + key, "需要布尔值");
    return value.booleanValue();
  }

  private double requiredNumber(JsonNode node, String key, double min, double max, String at) {
    return finiteNumber(node.get(key), min, max, at + "." + key);
  }

  private double finiteNumber(JsonNode value, double min, double max, String at) {
    if (value == null || !value.isNumber() || !Double.isFinite(value.doubleValue())
        || value.doubleValue() < min || value.doubleValue() > max)
      throw invalid(at, "需要有限数字，范围[" + min + "," + max + "]");
    return value.doubleValue();
  }

  private ApiException invalid(String at, String message) {
    return ApiException.bad(at + ": " + message);
  }

  private double number(JsonNode n, String key, double def, double min, double max) {
    if (!n.has(key)) return def;
    JsonNode v = n.get(key);
    if (!v.isNumber()
        || !Double.isFinite(v.doubleValue())
        || v.doubleValue() < min
        || v.doubleValue() > max) throw ApiException.bad("参数范围错误: " + key);
    return v.doubleValue();
  }
}

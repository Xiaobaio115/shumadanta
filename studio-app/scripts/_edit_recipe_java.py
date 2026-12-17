from pathlib import Path
p = Path("backend/src/main/java/cn/digitaltart/studio/Recipe.java")
t = p.read_text(encoding="utf-8")

old_dispatch = '    if (kind.equals("POLYGON")) return normalizePolygon(mask, at);\n'
new_dispatch = old_dispatch + '    if (kind.equals("ALPHA")) return normalizeAlpha(mask, at);\n'
assert old_dispatch in t
t = t.replace(old_dispatch, new_dispatch, 1)

anchor = '  /** Closed lasso selection: 3..256 normalized vertices, non-degenerate area. */\n'
alpha_method = '''  /** Model-produced subject/hair matte: real semantic alpha, never geometry. */
  private ObjectNode normalizeAlpha(JsonNode mask, String at) {
    exactFields(mask, at, "kind", "version", "inverted", "feather", "classes");
    versionOne(mask, at);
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
    ObjectNode normalized = Json.obj().put("kind", "ALPHA").put("version", 1)
        .put("inverted", requiredBool(mask, "inverted", at))
        .put("feather", requiredNumber(mask, "feather", 0, .05, at));
    normalized.set("classes", normalizedClasses);
    return normalized;
  }

'''
assert anchor in t
t = t.replace(anchor, alpha_method + anchor, 1)

constant_anchor = "  private static final String[] COLOR_PARAMS = {"
assert constant_anchor in t
t = t.replace(constant_anchor,
    '  private static final Set<String> ALPHA_CLASSES =\n'
    '      Set.of("HAIR", "BODY_SKIN", "FACE_SKIN", "CLOTHES", "ACCESSORY");\n\n' + constant_anchor, 1)
p.write_text(t, encoding="utf-8")
print("patched")

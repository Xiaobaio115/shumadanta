package cn.digitaltart.studio;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;

public final class Json {
  public static final ObjectMapper M =
      new ObjectMapper()
          .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
          .enable(com.fasterxml.jackson.core.JsonParser.Feature.STRICT_DUPLICATE_DETECTION);

  public static ObjectNode obj() {
    return M.createObjectNode();
  }

  public static JsonNode read(String text) {
    try {
      return M.readTree(text);
    } catch (JsonProcessingException e) {
      throw ApiException.bad("JSON 格式错误");
    }
  }

  public static String str(Object value) {
    try {
      return M.writeValueAsString(value);
    } catch (JsonProcessingException e) {
      throw new IllegalStateException(e);
    }
  }

  public static String canonical(JsonNode node) {
    if (node.isObject()) {
      ObjectNode out = obj();
      new TreeSet<String>() {
        {
          node.fieldNames().forEachRemaining(this::add);
        }
      }.forEach(k -> out.set(k, read(canonical(node.get(k)))));
      return str(out);
    }
    if (node.isArray()) {
      ArrayNode out = M.createArrayNode();
      node.forEach(n -> out.add(read(canonical(n))));
      return str(out);
    }
    return str(node);
  }

  public static String hash(String value) {
    return hash(value.getBytes(StandardCharsets.UTF_8));
  }

  public static String hash(byte[] value) {
    try {
      return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value));
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  public static String id() {
    return UUID.randomUUID().toString();
  }

  public static void fields(JsonNode n, String... allowed) {
    if (n == null || !n.isObject()) throw ApiException.bad("需要JSON对象");
    Set<String> s = Set.of(allowed);
    n.fieldNames()
        .forEachRemaining(
            k -> {
              if (!s.contains(k)) throw ApiException.bad("不支持字段: " + k);
            });
  }

  public static String text(JsonNode n, String key) {
    if (!n.path(key).isTextual() || n.path(key).asText().isBlank())
      throw ApiException.bad("缺少字段: " + key);
    return n.path(key).asText();
  }

  public static int integer(JsonNode n, String key, int def, int min, int max) {
    if (!n.has(key)) return def;
    JsonNode v = n.get(key);
    if (!v.isIntegralNumber() || !v.canConvertToInt() || v.intValue() < min || v.intValue() > max)
      throw ApiException.bad("整数范围错误: " + key);
    return v.intValue();
  }

  public static boolean bool(JsonNode n, String key, boolean def) {
    if (!n.has(key)) return def;
    if (!n.get(key).isBoolean()) throw ApiException.bad("布尔值错误: " + key);
    return n.get(key).booleanValue();
  }

  public static int match(String header) {
    if (header == null) throw new ApiException(428, "PRECONDITION_REQUIRED", "请提供If-Match版本");
    try {
      if (!header.matches("(?:0|[1-9][0-9]*|\"(?:0|[1-9][0-9]*)\")"))
        throw new IllegalArgumentException();
      return Integer.parseInt(header.replace("\"", ""));
    } catch (Exception e) {
      throw ApiException.bad("If-Match格式错误");
    }
  }
}

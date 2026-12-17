package cn.digitaltart.studio;

import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.*;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
public class LocalSecurity extends OncePerRequestFilter {
  public final String nonce = Json.id() + Json.id();
  final String workerToken;
  public LocalSecurity(@Value("${studio.worker-token:}") String token) {
    workerToken = token;
  }

  public boolean configured() {
    return !workerToken.isBlank();
  }

  /** Desktop builds bind a loopback port chosen at launch; keep the allowlist to loopback only. */
  static boolean loopbackHost(String host) {
    if (host == null) return false;
    var match = java.util.regex.Pattern.compile(
        "^(localhost|127\\.0\\.0\\.1|\\[::1\\])(?::([0-9]{1,5}))?$",
        java.util.regex.Pattern.CASE_INSENSITIVE).matcher(host);
    if (!match.matches()) return false;
    return match.group(2) == null || validPort(Integer.parseInt(match.group(2)));
  }

  private static boolean validPort(int port) {
    return port > 0 && port <= 65535;
  }

  static boolean loopbackOrigin(String origin) {
    if (origin == null) return false;
    try {
      URI uri = new URI(origin.toLowerCase(Locale.ROOT));
      return "http".equals(uri.getScheme())
          && uri.getHost() != null
          && Set.of("127.0.0.1", "localhost", "[::1]").contains(uri.getHost())
          && validPort(uri.getPort())
          && uri.getUserInfo() == null
          && uri.getRawQuery() == null
          && uri.getRawFragment() == null
          && (uri.getPath().isEmpty() || "/".equals(uri.getPath()));
    } catch (URISyntaxException e) {
      return false;
    }
  }

  static boolean equal(String a, String b) {
    return a != null
        && b != null
        && MessageDigest.isEqual(
            a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
  }

  @Override
  protected void doFilterInternal(
      HttpServletRequest req, HttpServletResponse res, FilterChain chain)
      throws ServletException, IOException {
    String requestId = Json.id();
    req.setAttribute("requestId", requestId);
    res.setHeader("X-Request-Id", requestId);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    try {
      String uri = req.getRequestURI();
      String lowerUri = uri.toLowerCase(Locale.ROOT);
      if (java.util.regex.Pattern.compile("%[0-7][0-9a-f]").matcher(lowerUri).find()
          || uri.contains(";")
          || uri.contains("\\")
          || uri.contains("//")
          || Arrays.stream(uri.split("/", -1)).anyMatch(p -> p.equals(".") || p.equals(".."))
          || List.of("%2f", "%5c", "%2e", "%3b", "%25").stream().anyMatch(lowerUri::contains))
        throw new ApiException(400, "INVALID_PATH", "不接受歧义请求路径");
      String host = req.getHeader("Host"), origin = req.getHeader("Origin");
      if (!loopbackHost(host))
        throw new ApiException(403, "HOST_REJECTED", "Host不是允许的本机地址");
      if (origin != null && !loopbackOrigin(origin))
        throw new ApiException(403, "ORIGIN_REJECTED", "不允许此请求来源");
      boolean internal = req.getRequestURI().startsWith("/internal/");
      if (internal) {
        if (origin != null)
          throw new ApiException(403, "INTERNAL_BROWSER_FORBIDDEN", "内部接口不接受浏览器来源");
        if (!configured()) throw new ApiException(503, "WORKER_NOT_CONFIGURED", "未配置worker凭证");
        if (!equal(req.getHeader("Authorization"), "Bearer " + workerToken))
          throw new ApiException(401, "WORKER_AUTH_FAILED", "worker身份验证失败");
      } else if (req.getRequestURI().startsWith("/api/")) {
        if (origin != null) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Vary", "Origin");
          res.setHeader("Access-Control-Expose-Headers", "ETag,X-Request-Id");
        }
        if ("OPTIONS".equals(req.getMethod())) {
          if (origin == null) throw new ApiException(403, "ORIGIN_REJECTED", "预检缺少来源");
          res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,OPTIONS");
          res.setHeader(
              "Access-Control-Allow-Headers",
              "Content-Type,X-Studio-Nonce,If-Match,Idempotency-Key");
          res.setStatus(204);
          return;
        }
        if (!Set.of("GET", "HEAD").contains(req.getMethod())
            && !equal(req.getHeader("X-Studio-Nonce"), nonce))
          throw new ApiException(403, "NONCE_REQUIRED", "会话已失效，请重新初始化");
        if ("cross-site".equals(req.getHeader("Sec-Fetch-Site")) && origin == null)
          throw new ApiException(403, "ORIGIN_REJECTED", "拒绝跨站请求");
      }
      chain.doFilter(req, res);
    } catch (ApiException e) {
      res.setStatus(e.status);
      res.setContentType("application/json;charset=UTF-8");
      res.getWriter().write(Json.str(error(e, requestId)));
    }
  }

  static Object error(ApiException e, Object requestId) {
    return Catalog.map(
        "error",
        Catalog.map(
            "code",
            e.code,
            "message",
            e.getMessage(),
            "retryable",
            e.retryable,
            "details",
            Map.of()),
        "requestId",
        requestId);
  }
}

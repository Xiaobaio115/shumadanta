package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class LocalSessionRecoveryTest {
  private MockHttpServletRequest request(String method, String nonce) {
    var request = new MockHttpServletRequest(method, "/api/v1/photos/p1/revisions");
    request.addHeader("Host", "127.0.0.1:8080");
    request.addHeader("Origin", "http://127.0.0.1:8080");
    if (nonce != null) request.addHeader("X-Studio-Nonce", nonce);
    return request;
  }

  @ParameterizedTest
  @ValueSource(strings = {"POST", "PUT", "PATCH", "DELETE"})
  void oldSessionIsRejectedBeforeBusinessAndFreshSessionExecutesOnce(String method) throws Exception {
    var oldProcess = new LocalSecurity("test-token");
    var currentProcess = new LocalSecurity("test-token");
    assertNotEquals(oldProcess.nonce, currentProcess.nonce);
    var calls = new AtomicInteger();
    var rejected = new MockHttpServletResponse();
    currentProcess.doFilter(request(method, oldProcess.nonce), rejected,
        (req, res) -> calls.incrementAndGet());
    assertEquals(403, rejected.getStatus());
    assertEquals("NONCE_REQUIRED", Json.M.readTree(rejected.getContentAsByteArray()).path("error").path("code").asText());
    assertEquals(0, calls.get(), "A nonce rejection must never enter the business handler");

    var accepted = new MockHttpServletResponse();
    currentProcess.doFilter(request(method, currentProcess.nonce), accepted,
        (req, res) -> calls.incrementAndGet());
    assertEquals(200, accepted.getStatus());
    assertEquals(1, calls.get());
  }

  @ParameterizedTest
  @ValueSource(strings = {"GET", "HEAD"})
  void readsDoNotRequireSessionNonce(String method) throws Exception {
    var security = new LocalSecurity("test-token");
    var calls = new AtomicInteger();
    var response = new MockHttpServletResponse();
    security.doFilter(request(method, null), response, (req, res) -> calls.incrementAndGet());
    assertEquals(200, response.getStatus());
    assertEquals(1, calls.get());
  }

  @Test
  void refreshingNonceCannotBypassOriginRestriction() throws Exception {
    var security = new LocalSecurity("test-token");
    var request = request("POST", security.nonce);
    request.removeHeader("Origin");
    request.addHeader("Origin", "https://example.invalid");
    var calls = new AtomicInteger();
    var response = new MockHttpServletResponse();
    security.doFilter(request, response, (req, res) -> calls.incrementAndGet());
    assertEquals(403, response.getStatus());
    assertEquals("ORIGIN_REJECTED", Json.M.readTree(response.getContentAsByteArray()).path("error").path("code").asText());
    assertEquals(0, calls.get());
  }
}

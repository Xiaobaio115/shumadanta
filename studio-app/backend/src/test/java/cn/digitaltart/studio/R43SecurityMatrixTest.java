package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;
import org.springframework.mock.web.*;

class R43SecurityMatrixTest {
  static final String HOST="127.0.0.1:18543", ORIGIN="http://127.0.0.1:18544";
  final LocalSecurity security=new LocalSecurity("r43-fixture-worker-token");
  record Result(MockHttpServletResponse response,boolean reached) {}
  Result request(String method,String uri,String host,String origin,Map<String,String> extra) throws Exception {
    var req=new MockHttpServletRequest(method,uri);if(host!=null)req.addHeader("Host",host);if(origin!=null)req.addHeader("Origin",origin);
    extra.forEach(req::addHeader);var res=new MockHttpServletResponse();var reached=new AtomicBoolean();
    security.doFilter(req,res,(a,b)->{reached.set(true);res.setStatus(204);});
    assertEquals("nosniff",res.getHeader("X-Content-Type-Options"));
    assertNotNull(res.getHeader("X-Request-Id"));return new Result(res,reached.get());
  }
  void rejected(Result result,int status,String code) throws Exception {
    assertFalse(result.reached);assertEquals(status,result.response.getStatus());
    assertEquals(code,Json.M.readTree(result.response.getContentAsByteArray()).at("/error/code").asText());
  }
  @ParameterizedTest @NullSource @ValueSource(strings={"evil.example:18543","127.0.0.1.evil.example:18543","localhost.evil.example:18543","0.0.0.0:18543","192.168.1.4:18543","127.0.0.2:18543","[::2]:18543","evil@127.0.0.1:18543","http://127.0.0.1:18543","127.0.0.1:abc","127.0.0.1:18543,evil.example","localhost:0","localhost:65536","localhost:99999","localhost:","::1",""})
  void nonAllowlistedHostIsRejectedEvenWithValidNonceAndForwardedHost(String host) throws Exception {
    rejected(request("POST","/api/v1/projects",host,ORIGIN,Map.of("X-Studio-Nonce",security.nonce,"X-Forwarded-Host",HOST)),403,"HOST_REJECTED");
  }
  @ParameterizedTest @ValueSource(strings={"https://evil.example","http://127.0.0.1.evil.example:18544","http://localhost.evil.example:18544","http://192.168.1.4:18544","null","file://local","https://localhost:18544","http://localhost","http://user@localhost:18544","http://localhost:18544/path","http://[::2]:18544","http://localhost:18544 http://evil.example","http://localhost:18544?x=1","http://localhost:18544#x","http://localhost:0","http://localhost:65536"})
  void nonAllowlistedOriginIsRejectedWithValidNonce(String origin) throws Exception {
    var r=request("POST","/api/v1/projects",HOST,origin,Map.of("X-Studio-Nonce",security.nonce));
    rejected(r,403,"ORIGIN_REJECTED");assertNull(r.response.getHeader("Access-Control-Allow-Origin"));
  }
  @ParameterizedTest @ValueSource(strings={"127.0.0.1:18543","localhost:18543","LOCALHOST:18543","[::1]:18543","localhost","127.0.0.1","[::1]"})
  void loopbackHostAndIpv4OrLocalhostOriginAreAccepted(String host) throws Exception {
    for(String origin:Arrays.asList(null,ORIGIN,"http://localhost:18544","http://[::1]:18544")) {
      var r=request("POST","/api/v1/projects",host,origin,Map.of("X-Studio-Nonce",security.nonce));
      assertTrue(r.reached);assertEquals(204,r.response.getStatus());
    }
  }
  @ParameterizedTest @ValueSource(strings={"/api/../internal/v1/jobs/claim","/api/./v1/projects","/api//v1/projects","/api\\v1/projects","/api;foo/v1/projects","/%61pi/v1/projects","/%69nternal/v1/jobs/claim","/api/%2e%2e/internal","/api/%2E%2E/internal","/api/%252e%252e/internal","/api/%2f/v1","/api/%5c/v1","/api/%00/v1","/api/%3b/v1"})
  void ambiguousPathsNeverReachControllersEvenWithCredentials(String uri) throws Exception {
    rejected(request("POST",uri,HOST,ORIGIN,Map.of("X-Studio-Nonce",security.nonce,"Authorization","Bearer "+security.workerToken)),400,"INVALID_PATH");
  }
  @Test void preflightNonceCrossSiteAndWorkerBoundaries() throws Exception {
    rejected(request("POST","/api/v1/projects",HOST,ORIGIN,Map.of()),403,"NONCE_REQUIRED");
    rejected(request("POST","/api/v1/projects",HOST,ORIGIN,Map.of("X-Studio-Nonce","stale")),403,"NONCE_REQUIRED");
    rejected(request("GET","/api/v1/system/bootstrap",HOST,null,Map.of("Sec-Fetch-Site","cross-site")),403,"ORIGIN_REJECTED");
    var preflight=request("OPTIONS","/api/v1/projects",HOST,ORIGIN,Map.of());
    assertFalse(preflight.reached);assertEquals(204,preflight.response.getStatus());assertEquals(ORIGIN,preflight.response.getHeader("Access-Control-Allow-Origin"));
    rejected(request("OPTIONS","/api/v1/projects",HOST,null,Map.of()),403,"ORIGIN_REJECTED");
    rejected(request("POST","/internal/v1/jobs/claim",HOST,null,Map.of("X-Studio-Nonce",security.nonce)),401,"WORKER_AUTH_FAILED");
    rejected(request("POST","/internal/v1/jobs/claim",HOST,ORIGIN,Map.of("Authorization","Bearer "+security.workerToken)),403,"INTERNAL_BROWSER_FORBIDDEN");
    assertTrue(request("POST","/internal/v1/jobs/claim",HOST,null,Map.of("Authorization","Bearer "+security.workerToken)).reached);
    R43MigrationFixture.evidence("security-filter-boundaries",Map.of("status","passed","preflight",true,"nonce",true,"crossSiteWithoutOrigin",true,"workerTokenSeparated",true));
  }
  @Test void storageTraversalCannotWriteOutsideTheIsolatedRoot() throws Exception {
    Path dir=R43MigrationFixture.scenario("storage-boundary"),outside=dir.resolve("outside.txt");
    Files.writeString(outside,"R43 sentinel");Store store=new Store(dir.resolve("store").toString());
    List<String> keys=Arrays.asList(null,""," ","../outside.txt","a/../../outside.txt","a/./outside.txt","/outside.txt","C:/Windows/file","C:relative","//server/share","a\\..\\outside.txt","a//b","a/file:stream","a/\u0000bad","a/?bad");
    for(String key:keys)assertThrows(ApiException.class,()->store.prepare(key),String.valueOf(key));
    store.prepare("allowed/sub/file.bin");Files.writeString(store.resolve("allowed/sub/file.bin"),"inside");
    assertTrue(store.resolve("allowed/sub/file.bin").startsWith(dir.resolve("store")));
    assertEquals("R43 sentinel",Files.readString(outside));
    assertEquals("safe.png",Store.safeName("../../safe.png"));
    R43MigrationFixture.evidence("storage-boundary",Map.of("status","passed","rejectedKeys",keys.stream().map(String::valueOf).toList(),"sentinelSha256",new Store(dir.toString()).hash(outside),"symlinkRaceCovered",false));
  }
  @Test void ipv6LoopbackOriginUsesTheSameNonceAndCorsBoundary() throws Exception {
    String origin="http://[::1]:18544";
    var r=request("POST","/api/v1/projects","[::1]:18543",origin,Map.of("X-Studio-Nonce",security.nonce));
    assertTrue(r.reached);assertEquals(204,r.response.getStatus());
    assertEquals(origin,r.response.getHeader("Access-Control-Allow-Origin"));
    rejected(request("POST","/api/v1/projects","[::1]:18543",origin,Map.of()),403,"NONCE_REQUIRED");
    R43MigrationFixture.evidence("ipv6-origin",Map.of("status","passed","origin",origin,
      "uriHost",new java.net.URI(origin).getHost(),"acceptedWithNonce",true,"nonceStillRequired",true));
  }
}

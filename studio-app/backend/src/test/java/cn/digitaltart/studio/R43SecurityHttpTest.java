package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import java.io.*;
import java.net.*;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;
import org.springframework.boot.autoconfigure.web.servlet.MultipartProperties;

@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class R43SecurityHttpTest {
  ServletWebServerApplicationContext app;
  Path dir,spool;int port;String nonce,project;
  final HttpClient client=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
  static final String BOUNDARY="r43-local-synthetic-boundary";
  @BeforeAll void start() throws Exception {
    dir=R43MigrationFixture.scenario("security-http");spool=dir.resolve("multipart");Files.createDirectories(spool);
    app=(ServletWebServerApplicationContext)new SpringApplicationBuilder(StudioApplication.class).run(
      "--server.address=127.0.0.1","--server.port=0","--server.tomcat.basedir="+dir.resolve("tomcat"),
      "--studio.data-dir="+dir.resolve("data"),"--studio.worker-token=r43-http-worker",
      "--spring.servlet.multipart.location="+spool,"--spring.main.banner-mode=off");
    port=app.getWebServer().getPort();assertNotEquals(8080,port);assertTrue(port>0);
    nonce=app.getBean(LocalSecurity.class).nonce;
    project=Json.M.valueToTree(app.getBean(Catalog.class).createProject(Json.M.readTree("{\"name\":\"R43 isolated HTTP\"}"))).path("id").asText();
    assertFalse(project.isBlank());
    var props=app.getBean(MultipartProperties.class);
    assertEquals(100L*1024*1024,props.getMaxFileSize().toBytes());
    assertEquals(2000L*1024*1024,props.getMaxRequestSize().toBytes());
  }
  @AfterAll void stop() throws Exception {
    if(app!=null)app.close();
    if(port>0) {
      assertThrows(IOException.class,()->{try(Socket socket=new Socket()){socket.connect(new InetSocketAddress("127.0.0.1",port),500);}});
      R43MigrationFixture.evidence("security-http-shutdown",Map.of("status","passed","port",port,"portClosed",true,"mainPort8080Used",false));
    }
  }
  record Wire(int status,String response) {}
  Wire raw(String method,String route,String host,Map<String,String> headers) throws Exception {
    try(Socket socket=new Socket()) {
      socket.connect(new InetSocketAddress("127.0.0.1",port),3000);socket.setSoTimeout(12000);
      StringBuilder req=new StringBuilder(method+" "+route+" HTTP/1.1\r\nHost: "+host+"\r\nConnection: close\r\n");
      headers.forEach((k,v)->req.append(k).append(": ").append(v).append("\r\n"));req.append("\r\n");
      socket.getOutputStream().write(req.toString().getBytes(StandardCharsets.US_ASCII));socket.getOutputStream().flush();socket.shutdownOutput();
      String response=new String(socket.getInputStream().readAllBytes(),StandardCharsets.UTF_8);
      assertTrue(response.startsWith("HTTP/1.1 "),response);
      return new Wire(Integer.parseInt(response.substring(9,12)),response);
    }
  }
  @Test void realHttpHostOriginAndLiteralTraversalMatrix() throws Exception {
    List<Map<String,Object>> cases=new ArrayList<>();
    Wire good=raw("GET","/api/v1/system/bootstrap","127.0.0.1:"+port,Map.of());assertEquals(200,good.status);
    for(String host:List.of("evil.example:"+port,"localhost.evil.example:"+port,"127.0.0.1.evil.example:"+port)) {
      Wire r=raw("GET","/api/v1/system/bootstrap",host,Map.of());assertEquals(403,r.status);assertTrue(r.response.contains("HOST_REJECTED"));
      cases.add(Map.of("kind","Host","input",host,"status",r.status));
    }
    for(String origin:List.of("https://evil.example","null","http://localhost.evil.example:"+port)) {
      Wire r=raw("GET","/api/v1/system/bootstrap","127.0.0.1:"+port,Map.of("Origin",origin));assertEquals(403,r.status);assertTrue(r.response.contains("ORIGIN_REJECTED"));
      cases.add(Map.of("kind","Origin","input",origin,"status",r.status));
    }
    for(String route:List.of("/api/../internal/v1/jobs/claim","/api/%2e%2e/internal/v1/jobs/claim","/api/%252e%252e/internal","/api//v1/projects","/%61pi/v1/projects","/api;ignored/v1/projects","/api/%5c/v1/projects")) {
      Wire r=raw("GET",route,"127.0.0.1:"+port,Map.of());assertEquals(400,r.status,route+"\n"+r.response);
      cases.add(Map.of("kind","path","input",route,"status",r.status,"applicationEnvelope",r.response.contains("INVALID_PATH")));
    }
    R43MigrationFixture.evidence("security-real-http-matrix",Map.of("status","passed","port",port,"cases",cases));
  }
  Map<String,Object> persisted() throws IOException {
    Database db=app.getBean(Database.class);Map<String,Object> out=new LinkedHashMap<>();
    for(String table:List.of("photo_asset","file_blob","import_group","photo_import_source","job"))out.put(table,db.query("SELECT * FROM "+table+" ORDER BY rowid"));
    Path originals=dir.resolve("data/originals");Map<String,String> hashes=new TreeMap<>();
    if(Files.exists(originals))try(var stream=Files.list(originals)){for(Path p:stream.toList())hashes.put(p.getFileName().toString(),app.getBean(Store.class).hash(p));}
    out.put("originalFileHashes",hashes);return out;
  }
  HttpResponse<String> multipart(HttpRequest.BodyPublisher body) throws Exception {
    return client.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+"/api/v1/projects/"+project+"/imports"))
      .timeout(Duration.ofSeconds(45)).header("X-Studio-Nonce",nonce).header("Idempotency-Key",UUID.randomUUID().toString())
      .header("Content-Type","multipart/form-data; boundary="+BOUNDARY).POST(body).build(),HttpResponse.BodyHandlers.ofString());
  }
  byte[] prefix(String name) {return ("--"+BOUNDARY+"\r\nContent-Disposition: form-data; name=\"files\"; filename=\""+name+"\"\r\nContent-Type: image/png\r\n\r\n").getBytes(StandardCharsets.US_ASCII);}
  byte[] suffix() {return ("\r\n--"+BOUNDARY+"--\r\n").getBytes(StandardCharsets.US_ASCII);}
  @Test void actualProductionUploadLimitsRejectBeforeCatalogMutation() throws Exception {
    // Small positive multipart control with an untrusted filename; no image downloads or worker needed.
    byte[] png=Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jLwAAAABJRU5ErkJggg==");
    ByteArrayOutputStream small=new ByteArrayOutputStream();small.write(prefix("../../safe.png"));small.write(png);small.write(suffix());
    var accepted=multipart(HttpRequest.BodyPublishers.ofByteArray(small.toByteArray()));assertEquals(202,accepted.statusCode(),accepted.body());
    assertEquals("safe.png",app.getBean(Database.class).one("SELECT display_name FROM photo_asset").get("display_name"));
    var before=persisted();
    ByteArrayOutputStream many=new ByteArrayOutputStream();
    for(int i=0;i<21;i++){many.write(prefix("small-"+i+".png"));many.write(png);many.write("\r\n".getBytes(StandardCharsets.US_ASCII));}
    many.write(("--"+BOUNDARY+"--\r\n").getBytes(StandardCharsets.US_ASCII));
    var tooMany=multipart(HttpRequest.BodyPublishers.ofByteArray(many.toByteArray()));assertEquals(400,tooMany.statusCode(),tooMany.body());assertEquals(before,persisted());
    long size=100L*1024*1024+1;byte[] head=prefix("oversize.png"),tail=suffix();
    HttpRequest.BodyPublisher streaming=HttpRequest.BodyPublishers.ofInputStream(()->{
      InputStream zeroes=new InputStream(){long remaining=size;
        public int read(){if(remaining==0)return -1;remaining--;return 0;}
        public int read(byte[] b,int off,int len){if(len==0)return 0;if(remaining==0)return -1;int n=(int)Math.min(len,remaining);Arrays.fill(b,off,off+n,(byte)0);remaining-=n;return n;}};
      return new SequenceInputStream(Collections.enumeration(List.of(new ByteArrayInputStream(head),zeroes,new ByteArrayInputStream(tail))));
    });
    var fileLimit=multipart(HttpRequest.BodyPublishers.fromPublisher(streaming,head.length+size+tail.length));
    assertEquals(413,fileLimit.statusCode(),fileLimit.body());assertTrue(fileLimit.body().contains("UPLOAD_TOO_LARGE"));assertEquals(before,persisted());
    long requestSize=2000L*1024*1024+1;
    Wire requestLimit=raw("POST","/api/v1/projects/"+project+"/imports","127.0.0.1:"+port,Map.of(
      "Content-Length",Long.toString(requestSize),"Content-Type","multipart/form-data; boundary="+BOUNDARY,
      "X-Studio-Nonce",nonce,"Idempotency-Key","over-request-size"));
    assertEquals(413,requestLimit.status,requestLimit.response);assertTrue(requestLimit.response.contains("UPLOAD_TOO_LARGE"));assertEquals(before,persisted());
    long pending=-1;for(int i=0;i<100;i++){try(var stream=Files.list(spool)){pending=stream.count();}if(pending==0)break;Thread.sleep(20);}
    assertEquals(0,pending,"Rejected multipart temporary files must be removed by servlet cleanup");
    R43MigrationFixture.evidence("security-upload-limits",Catalog.map("status","passed","port",port,
      "fileLimitBytes",100L*1024*1024,"filePayloadBytes",size,"fileResponse",fileLimit.statusCode(),
      "requestLimitBytes",2000L*1024*1024,"requestDeclaredBytes",requestSize,"requestResponse",requestLimit.status,
      "requestLimitMethod","Content-Length early rejection; no 2GB body sent","twentyOneFilesResponse",tooMany.statusCode(),
      "catalogAndOriginalsUnchanged",before));
  }
}

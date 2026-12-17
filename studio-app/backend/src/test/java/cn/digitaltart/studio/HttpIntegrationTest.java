package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.*;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class HttpIntegrationTest {
  @TempDir Path temp;
  Database db;
  Store store;
  Catalog catalog;
  Jobs jobs;
  Recipe recipes;
  LocalSecurity security;
  MockMvc mvc;
  static final String HOST = "127.0.0.1:8080", ORIGIN = "http://127.0.0.1:5173";

  @BeforeEach
  void setup() throws Exception {
    store = new Store(temp.toString());
    db = new Database(store);
    recipes = new Recipe();
    catalog = new Catalog(db, store, recipes);
    jobs = new Jobs(db, catalog, store, recipes);
    security = new LocalSecurity("http-test-only-token");
    mvc = build(security);
  }

  MockMvc build(LocalSecurity filter) {
    return MockMvcBuilders.standaloneSetup(
            new ApiController(catalog, jobs, filter, db, store), new WorkerController(jobs))
        .setControllerAdvice(new Errors())
        .addFilters(filter)
        .build();
  }

  @AfterEach
  void close() throws Exception {
    if (db != null) db.close();
  }

  JsonNode data(MvcResult result) throws Exception {
    return Json.M.readTree(result.getResponse().getContentAsByteArray()).path("data");
  }

  @Test
  void browserBootstrapCorsAndLocalBoundary() throws Exception {
    mvc.perform(get("/api/v1/system/bootstrap").header("Host", HOST).header("Origin", ORIGIN))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.data.nonce").value(security.nonce))
        .andExpect(jsonPath("$.requestId").isNotEmpty())
        .andExpect(header().string("Cache-Control", "no-store"))
        .andExpect(header().string("Access-Control-Allow-Origin", ORIGIN));
    mvc.perform(get("/api/v1/system/bootstrap").header("Host", "evil.example:8080"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.error.code").value("HOST_REJECTED"));
    mvc.perform(
            get("/api/v1/system/bootstrap")
                .header("Host", HOST)
                .header("Origin", "https://evil.example"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.error.code").value("ORIGIN_REJECTED"));
    mvc.perform(
            get("/api/v1/system/bootstrap")
                .header("Host", HOST)
                .header("Sec-Fetch-Site", "cross-site"))
        .andExpect(status().isForbidden());
    mvc.perform(
            post("/api/v1/projects")
                .header("Host", HOST)
                .contentType("application/json")
                .content("{\"name\":\"x\"}"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.error.code").value("NONCE_REQUIRED"));
    mvc.perform(
            options("/api/v1/projects")
                .header("Host", HOST)
                .header("Origin", ORIGIN)
                .header("Access-Control-Request-Method", "POST")
                .header("Access-Control-Request-Headers", "X-Studio-Nonce"))
        .andExpect(status().isNoContent())
        .andExpect(
            header()
                .string(
                    "Access-Control-Allow-Headers",
                    "Content-Type,X-Studio-Nonce,If-Match,Idempotency-Key"));
  }

  @Test
  void ambiguousPathsCannotBypassAuthenticationAndMethodErrorsUseEnvelope() throws Exception {
    for (String uri :
        List.of(
            "/internal;foo/v1/jobs/claim",
            "/api;foo/v1/projects",
            "/internal%3bfoo/v1/jobs/claim",
            "/%69nternal/v1/jobs/claim",
            "/%61pi/v1/projects",
            "/api//v1/projects",
            "/api/./v1/projects")) {
      mvc.perform(
              post(uri)
                  .with(
                      request -> {
                        request.setRequestURI(uri);
                        return request;
                      })
                  .header("Host", HOST)
                  .contentType("application/json")
                  .content("{}"))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.error.code").value("INVALID_PATH"));
    }
    mvc.perform(
            delete("/api/v1/projects")
                .header("Host", HOST)
                .header("X-Studio-Nonce", security.nonce))
        .andExpect(status().isMethodNotAllowed())
        .andExpect(jsonPath("$.error.code").value("METHOD_NOT_ALLOWED"));
    mvc.perform(
            post("/api/v1/projects")
                .header("Host", HOST)
                .header("X-Studio-Nonce", security.nonce)
                .contentType("text/plain")
                .content("test"))
        .andExpect(status().isUnsupportedMediaType())
        .andExpect(jsonPath("$.error.code").value("UNSUPPORTED_MEDIA_TYPE"));
  }

  @Test
  void workerAuthenticationIsSeparateAndCapabilitiesAreTruthful() throws Exception {
    String route = "/internal/v1/workers/register";
    String body =
        "{\"workerId\":\"http-worker\",\"capabilities\":[\"INGEST\"],\"decoders\":[\"PNG\"]}";
    mvc.perform(
            post(route)
                .header("Host", HOST)
                .header("X-Studio-Nonce", security.nonce)
                .contentType("application/json")
                .content(body))
        .andExpect(status().isUnauthorized())
        .andExpect(jsonPath("$.error.code").value("WORKER_AUTH_FAILED"));
    mvc.perform(
            post(route)
                .header("Host", HOST)
                .header("Authorization", "Bearer " + security.workerToken)
                .header("Origin", ORIGIN)
                .contentType("application/json")
                .content(body))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.error.code").value("INTERNAL_BROWSER_FORBIDDEN"));
    mvc.perform(
            post(route)
                .header("Host", HOST)
                .header("Authorization", "Bearer " + security.workerToken)
                .contentType("application/json")
                .content(body))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.data.leaseSeconds").value(30));
    JsonNode tools =
        data(mvc.perform(get("/api/v1/system/capabilities").header("Host", HOST)).andReturn())
            .path("tools");
    for (JsonNode tool : tools) {
      boolean ready = tool.path("toolId").asText().equals("PNG_DECODE");
      assertEquals(ready, tool.path("availability").asText().equals("READY"), tool.toString());
    }
    build(new LocalSecurity(""))
        .perform(post(route).header("Host", HOST).contentType("application/json").content(body))
        .andExpect(status().isServiceUnavailable())
        .andExpect(jsonPath("$.error.code").value("WORKER_NOT_CONFIGURED"));
  }

  @Test
  void multipartEtagErrorsAndRealArtifactDownload() throws Exception {
    String project =
        data(mvc.perform(
                    post("/api/v1/projects")
                        .header("Host", HOST)
                        .header("X-Studio-Nonce", security.nonce)
                        .contentType("application/json")
                        .content("{\"name\":\"HTTP 项目\"}"))
                .andExpect(status().isCreated())
                .andReturn())
            .path("id")
            .asText();
    BufferedImage image = new BufferedImage(12, 8, BufferedImage.TYPE_INT_RGB);
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    ImageIO.write(image, "png", bytes);
    JsonNode imported =
        data(
            mvc.perform(
                    multipart("/api/v1/projects/" + project + "/imports")
                        .file(
                            new MockMultipartFile(
                                "files", "real.png", "image/png", bytes.toByteArray()))
                        .header("Host", HOST)
                        .header("X-Studio-Nonce", security.nonce)
                        .header("Idempotency-Key", "http-import"))
                .andExpect(status().isAccepted())
                .andReturn());
    String photo = imported.path("photoIds").get(0).asText();
    mvc.perform(get("/api/v1/photos/" + photo).header("Host", HOST))
        .andExpect(header().string("ETag", "\"0\""));
    mvc.perform(
            patch("/api/v1/photos/" + photo + "/organization")
                .header("Host", HOST)
                .header("X-Studio-Nonce", security.nonce)
                .contentType("application/json")
                .content("{\"rating\":5}"))
        .andExpect(status().is(428))
        .andExpect(jsonPath("$.error.code").value("PRECONDITION_REQUIRED"));
    mvc.perform(
            patch("/api/v1/photos/" + photo + "/organization")
                .header("Host", HOST)
                .header("X-Studio-Nonce", security.nonce)
                .header("If-Match", "\"0\"")
                .contentType("application/json")
                .content("{\"rating\":5}"))
        .andExpect(status().isOk())
        .andExpect(header().string("ETag", "\"1\""));
    mvc.perform(
            patch("/api/v1/photos/" + photo + "/organization")
                .header("Host", HOST)
                .header("X-Studio-Nonce", security.nonce)
                .header("If-Match", "\"0\"")
                .contentType("application/json")
                .content("{\"rating\":1}"))
        .andExpect(status().isConflict());
    for (String invalid : List.of("-1", "W/\"1\"", "1\"", "\"1", "01", "*", "2147483648")) {
      mvc.perform(
              patch("/api/v1/photos/" + photo + "/organization")
                  .header("Host", HOST)
                  .header("X-Studio-Nonce", security.nonce)
                  .header("If-Match", invalid)
                  .contentType("application/json")
                  .content("{\"rating\":1}"))
          .andExpect(status().isBadRequest());
    }
    mvc.perform(
            post("/api/v1/projects")
                .header("Host", HOST)
                .header("X-Studio-Nonce", security.nonce)
                .contentType("application/json")
                .content("{"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.error.retryable").value(false));
    mvc.perform(get("/api/v1/photos/unknown").header("Host", HOST))
        .andExpect(status().isNotFound());

    jobs.register(Json.read("{\"workerId\":\"download-worker\",\"capabilities\":[\"INGEST\"]}"));
    JsonNode claim = Json.M.valueToTree(jobs.claim(Json.obj().put("workerId", "download-worker")));
    ObjectNode completion =
        Json.obj()
            .put("attemptId", claim.path("attemptId").asText())
            .put("leaseToken", claim.path("leaseToken").asText());
    var outputs = completion.putArray("outputs");
    for (String role : List.of("THUMBNAIL", "PROXY")) {
      String key = claim.path("outputPrefix").asText() + role + ".png";
      store.prepare(key);
      Files.write(store.resolve(key), bytes.toByteArray());
      outputs.add(
          Json.obj()
              .put("role", role)
              .put("tempKey", key)
              .put("sha256", store.hash(store.resolve(key)))
              .put("size", bytes.size())
              .put("mime", "image/png")
              .put("width", 12)
              .put("height", 8));
    }
    completion
        .putObject("metrics")
        .putObject("metadata")
        .put("width", 12)
        .put("height", 8)
        .put("format", "PNG")
        .put("orientation", 1)
        .put("isRaw", false);
    JsonNode complete =
        Json.M.valueToTree(jobs.complete(claim.path("job").path("id").asText(), completion));
    String artifact = complete.path("artifacts").get(0).path("id").asText();
    mvc.perform(get("/api/v1/artifacts/" + artifact + "/content").header("Host", HOST))
        .andExpect(status().isOk())
        .andExpect(content().contentType("image/png"))
        .andExpect(content().bytes(bytes.toByteArray()));
    String key =
        Catalog.s(
            db.one(
                "SELECT b.storage_key FROM artifact a JOIN file_blob b ON b.id=a.blob_id WHERE"
                    + " a.id=?",
                artifact),
            "storage_key");
    Files.delete(store.resolve(key));
    mvc.perform(get("/api/v1/artifacts/" + artifact + "/content").header("Host", HOST))
        .andExpect(status().isGone())
        .andExpect(jsonPath("$.error.code").value("ARTIFACT_MISSING"));
  }
}

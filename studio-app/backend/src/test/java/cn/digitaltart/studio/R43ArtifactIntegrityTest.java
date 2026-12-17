package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.*;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class R43ArtifactIntegrityTest {
  @TempDir Path temp;
  Database db;
  Store store;
  Catalog catalog;
  Jobs jobs;
  MockMvc mvc;
  String project;
  static final String HOST = "127.0.0.1:8080";

  @BeforeEach void setup() throws Exception {
    store = new Store(temp.toString());
    db = new Database(store);
    Recipe recipes = new Recipe();
    catalog = new Catalog(db, store, recipes);
    jobs = new Jobs(db, catalog, store, recipes);
    jobs.register(Json.read("{\"workerId\":\"artifact-test\",\"capabilities\":[\"INGEST\",\"PREVIEW\",\"EXPORT\"]}"));
    LocalSecurity security = new LocalSecurity("artifact-test-worker-token");
    mvc = MockMvcBuilders.standaloneSetup(new ApiController(catalog, jobs, security, db, store))
        .setControllerAdvice(new Errors()).addFilters(security).build();
    project = tree(catalog.createProject(Json.obj().put("name", "artifact integrity"))).path("id").asText();
  }

  @AfterEach void close() throws Exception { if (db != null) db.close(); }
  JsonNode tree(Object value) { return Json.M.valueToTree(value); }
  record Fixture(String id, String blobId, Path file, byte[] bytes, String mime, String photoId) {
    String url() { return "/api/v1/artifacts/" + id + "/content"; }
  }

  byte[] image(String format) throws Exception {
    BufferedImage image = new BufferedImage(12, 8, BufferedImage.TYPE_INT_RGB);
    for (int y = 0; y < 8; y++) for (int x = 0; x < 12; x++)
      image.setRGB(x, y, (x * 21 << 16) | (y * 31 << 8) | (x * y));
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    assertTrue(ImageIO.write(image, format, bytes));
    return bytes.toByteArray();
  }

  JsonNode complete(String format) throws Exception {
    JsonNode claim = tree(jobs.claim(Json.obj().put("workerId", "artifact-test")));
    String type = claim.path("job").path("type").asText();
    byte[] bytes = image(format);
    ObjectNode body = Json.obj().put("attemptId", claim.path("attemptId").asText())
        .put("leaseToken", claim.path("leaseToken").asText());
    ArrayNode outputs = body.putArray("outputs");
    for (String role : type.equals("INGEST") ? List.of("THUMBNAIL", "PROXY") : List.of(type)) {
      String key = claim.path("outputPrefix").asText() + role + (format.equals("PNG") ? ".png" : ".jpg");
      store.prepare(key); Files.write(store.resolve(key), bytes);
      outputs.add(Json.obj().put("role", role).put("tempKey", key).put("sha256", Json.hash(bytes))
          .put("size", bytes.length).put("mime", format.equals("PNG") ? "image/png" : "image/jpeg")
          .put("width", 12).put("height", 8));
    }
    ObjectNode metrics = body.putObject("metrics");
    if (type.equals("INGEST")) metrics.putObject("metadata").put("width", 12).put("height", 8)
        .put("orientation", 1).put("isRaw", false).put("format", format);
    return tree(jobs.complete(claim.path("job").path("id").asText(), body));
  }

  Fixture fixture(String role, String format) throws Exception {
    JsonNode imported = tree(catalog.imports(project, List.of(new MockMultipartFile(
        "files", "sample.png", "image/png", image("PNG"))), null, Json.id()));
    String photoId = imported.path("photoIds").get(0).asText();
    JsonNode job = complete(format);
    if (role.equals("PREVIEW") || role.equals("EXPORT")) {
      JsonNode photo = tree(catalog.photo(photoId));
      if (role.equals("PREVIEW")) {
        catalog.preview(photoId, Json.obj().put("revisionId", photo.path("currentRevisionId").asText()), null, false);
      } else {
        ObjectNode request = Json.obj().put("projectId", project);
        request.putArray("items").add(Json.obj().put("photoId", photoId)
            .put("revisionId", photo.path("currentRevisionId").asText()));
        request.putObject("options").put("format", format);
        catalog.exportBatch(request, Json.id());
      }
      job = complete(format);
    }
    JsonNode artifact = null;
    for (JsonNode value : job.path("artifacts")) if (role.equals(value.path("role").asText())) artifact = value;
    assertNotNull(artifact);
    String id = artifact.path("id").asText();
    Map<String, Object> blob = db.required("SELECT b.* FROM file_blob b JOIN artifact a ON a.blob_id=b.id WHERE a.id=?", id);
    Path file = store.resolve(Catalog.s(blob, "storage_key"));
    return new Fixture(id, Catalog.s(blob, "id"), file, Files.readAllBytes(file), artifact.path("mime").asText(), photoId);
  }

  ResultActions request(Fixture f) throws Exception { return mvc.perform(get(f.url()).header("Host", HOST)); }
  void rejected(Fixture f, String code) throws Exception {
    String response = request(f).andExpect(status().isGone()).andExpect(jsonPath("$.error.code").value(code))
        .andExpect(header().doesNotExist("Content-Disposition")).andReturn().getResponse().getContentAsString();
    assertFalse(response.contains(temp.toString()));
    assertFalse(response.contains(Catalog.s(db.required("SELECT storage_key FROM file_blob WHERE id=?", f.blobId()), "storage_key")));
  }

  @ParameterizedTest
  @CsvSource({"THUMBNAIL,PNG", "THUMBNAIL,JPEG", "PROXY,PNG", "PROXY,JPEG", "PREVIEW,PNG", "PREVIEW,JPEG", "EXPORT,PNG", "EXPORT,JPEG"})
  void validArtifactsKeepTheirBytesMimeAndDisposition(String role, String format) throws Exception {
    Fixture f = fixture(role, format);
    String disposition = request(f).andExpect(status().isOk()).andExpect(content().contentType(f.mime()))
        .andExpect(content().bytes(f.bytes())).andExpect(header().string("Cache-Control", "private, no-store"))
        .andReturn().getResponse().getHeader("Content-Disposition");
    assertTrue(disposition.startsWith(role.equals("EXPORT") ? "attachment;" : "inline;"));
  }

  @ParameterizedTest @ValueSource(strings = {"THUMBNAIL", "PROXY", "PREVIEW", "EXPORT"})
  void truncatedArtifactsFailBeforeDownloadHeadersAndCanRecoverExactBytes(String role) throws Exception {
    Fixture f = fixture(role, "PNG");
    Files.write(f.file(), Arrays.copyOf(f.bytes(), f.bytes().length / 2));
    rejected(f, "ARTIFACT_INTEGRITY_FAILED");
    Files.write(f.file(), f.bytes());
    request(f).andExpect(status().isOk()).andExpect(content().bytes(f.bytes()));
  }

  @ParameterizedTest @ValueSource(strings = {"THUMBNAIL", "PROXY", "PREVIEW", "EXPORT"})
  void sameLengthChangesFailHashValidation(String role) throws Exception {
    Fixture f = fixture(role, "JPEG");
    byte[] changed = f.bytes().clone(); changed[changed.length / 2] ^= 1;
    Files.write(f.file(), changed);
    rejected(f, "ARTIFACT_INTEGRITY_FAILED");
    assertArrayEquals(changed, Files.readAllBytes(f.file()), "Validation never rewrites a user file");
  }

  @ParameterizedTest @CsvSource({"MISSING,ARTIFACT_MISSING", "QUARANTINED,ARTIFACT_INTEGRITY_FAILED"})
  void nonReadyRegisteredArtifactsNeverLeakEvenWhenBytesRemain(String state, String code) throws Exception {
    Fixture f = fixture("PROXY", "PNG");
    db.execute("UPDATE file_blob SET state=? WHERE id=?", state, f.blobId());
    rejected(f, code);
    assertEquals(state, db.required("SELECT state FROM file_blob WHERE id=?", f.blobId()).get("state"));
    assertArrayEquals(f.bytes(), Files.readAllBytes(f.file()));
  }

  @Test void missingFileRecordsMissingAndNewPreviewCanBeGenerated() throws Exception {
    Fixture f = fixture("PREVIEW", "PNG"); Files.delete(f.file());
    rejected(f, "ARTIFACT_MISSING");
    assertEquals("MISSING", db.required("SELECT state FROM file_blob WHERE id=?", f.blobId()).get("state"));
    JsonNode photo = tree(catalog.photo(f.photoId()));
    catalog.preview(f.photoId(), Json.obj().put("revisionId", photo.path("currentRevisionId").asText()), null, false);
    JsonNode replacement = complete("PNG").path("artifacts").get(0);
    assertNotEquals(f.id(), replacement.path("id").asText());
    mvc.perform(get(replacement.path("url").asText()).header("Host", HOST))
        .andExpect(status().isOk()).andExpect(content().bytes(f.bytes()));
    rejected(f, "ARTIFACT_MISSING");
  }

  @Test void rangeAndHeadPreserveMetadata() throws Exception {
    Fixture f = fixture("EXPORT", "JPEG");
    mvc.perform(get(f.url()).header("Host", HOST).header("Range", "bytes=2-7"))
        .andExpect(status().isPartialContent()).andExpect(content().bytes(Arrays.copyOfRange(f.bytes(), 2, 8)))
        .andExpect(header().string("Content-Range", "bytes 2-7/" + f.bytes().length));
    mvc.perform(head(f.url()).header("Host", HOST)).andExpect(status().isOk())
        .andExpect(header().longValue("Content-Length", f.bytes().length));
    // MockMvc bypasses the container that suppresses a HEAD body; verify the wire body in the live runner.
  }

  @Test void rangeCannotHideDamageElsewhereInTheArtifact() throws Exception {
    Fixture f = fixture("EXPORT", "JPEG");
    byte[] changed = f.bytes().clone(); changed[changed.length - 1] ^= 1; Files.write(f.file(), changed);
    mvc.perform(get(f.url()).header("Host", HOST).header("Range", "bytes=0-7"))
        .andExpect(status().isGone()).andExpect(jsonPath("$.error.code").value("ARTIFACT_INTEGRITY_FAILED"))
        .andExpect(header().doesNotExist("Content-Disposition"));
  }

  @Test void directoryInPlaceOfArtifactIsMissingNotAnInternalError() throws Exception {
    Fixture f = fixture("THUMBNAIL", "PNG"); Files.delete(f.file()); Files.createDirectory(f.file());
    rejected(f, "ARTIFACT_MISSING"); assertTrue(Files.isDirectory(f.file()));
  }
}

package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;

/** Actual Spring Boot HTTP/Jackson/filter wiring and SQLite; worker pixels are explicit fixtures. */
class R5ReshapeIntegrationTest {
  @TempDir Path temp;
  ServletWebServerApplicationContext context;
  Database db;
  Store store;
  int port;
  String nonce;
  static final String WORKER = "r5-fixture-worker", TOKEN = "r5-test-only-token";

  @BeforeEach void start() throws Exception { open(); }
  @AfterEach void close() { if (context != null) { context.close(); context = null; } }

  void open() throws Exception {
    SpringApplication app = new SpringApplication(StudioApplication.class);
    app.setRegisterShutdownHook(false);
    // Command-line properties override application.yml and any inherited STUDIO_DATA_DIR.
    context = (ServletWebServerApplicationContext) app.run("--server.port=0", "--server.address=127.0.0.1",
        "--studio.data-dir=" + temp.toAbsolutePath(), "--studio.worker-token=" + TOKEN,
        "--spring.main.banner-mode=off");
    db = context.getBean(Database.class);
    store = context.getBean(Store.class);
    port = context.getWebServer().getPort();
    assertEquals(temp.toRealPath(), store.root.toRealPath());
    Map<String, Object> main = db.query("PRAGMA database_list").stream()
        .filter(row -> row.get("name").equals("main")).findFirst().orElseThrow();
    assertEquals(temp.resolve("app.db").toRealPath(), Path.of(main.get("file").toString()).toRealPath());
    assertEquals(4, ((Number) db.one("SELECT max(version) AS v FROM schema_version").get("v")).intValue());
    System.out.println("R5_ISOLATED_SPRING_SQLITE root=" + store.root + " sqlite=" + main.get("file") + " port=" + port);
    nonce = send("GET", "/api/v1/system/bootstrap", null, null, 200).get("nonce").asText();
  }

  record Response(int status, Map<String, String> headers, byte[] body) {
    JsonNode json() throws IOException { return Json.M.readTree(body); }
  }

  // A socket allows the production allowlisted Host header on an OS-assigned loopback port.
  // No global JDK HTTP/header properties or production security configuration are changed.
  Response raw(String method, String route, byte[] body, String contentType, String version) throws Exception {
    try (Socket socket = new Socket("127.0.0.1", port)) {
      socket.setSoTimeout(15000);
      String headers = method + " " + route + " HTTP/1.1\r\nHost: 127.0.0.1:8080\r\nConnection: close\r\n"
          + "Content-Type: " + contentType + "\r\nContent-Length: " + body.length + "\r\n"
          + "Idempotency-Key: " + Json.id() + "\r\n"
          + (route.startsWith("/internal/") ? "Authorization: Bearer " + TOKEN + "\r\n" : "")
          + (nonce == null ? "" : "X-Studio-Nonce: " + nonce + "\r\n")
          + (version == null ? "" : "If-Match: \"" + version + "\"\r\n") + "\r\n";
      OutputStream output = socket.getOutputStream();
      output.write(headers.getBytes(StandardCharsets.UTF_8));
      output.write(body);
      output.flush();
      InputStream input = new BufferedInputStream(socket.getInputStream());
      int status = Integer.parseInt(line(input).split(" ")[1]);
      Map<String, String> responseHeaders = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
      String line;
      while (!(line = line(input)).isEmpty()) {
        int colon = line.indexOf(':');
        responseHeaders.put(line.substring(0, colon), line.substring(colon + 1).trim());
      }
      ByteArrayOutputStream bytes = new ByteArrayOutputStream();
      if ("chunked".equalsIgnoreCase(responseHeaders.get("Transfer-Encoding"))) {
        int length;
        while ((length = Integer.parseInt(line(input).split(";")[0], 16)) != 0) {
          bytes.write(input.readNBytes(length));
          assertEquals("", line(input));
        }
      } else if (responseHeaders.containsKey("Content-Length")) {
        bytes.write(input.readNBytes(Integer.parseInt(responseHeaders.get("Content-Length"))));
      } else input.transferTo(bytes);
      return new Response(status, responseHeaders, bytes.toByteArray());
    }
  }

  String line(InputStream input) throws IOException {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    int c;
    while ((c = input.read()) != -1 && c != '\n') if (c != '\r') bytes.write(c);
    if (c == -1 && bytes.size() == 0) throw new EOFException("HTTP response ended early");
    return bytes.toString(StandardCharsets.UTF_8);
  }

  JsonNode send(String method, String route, JsonNode body, String version, int status) throws Exception {
    Response response = raw(method, route, body == null ? new byte[0] : Json.str(body).getBytes(StandardCharsets.UTF_8),
        "application/json", version);
    assertEquals(status, response.status(), new String(response.body(), StandardCharsets.UTF_8));
    assertTrue(response.json().hasNonNull("requestId"));
    return response.json().path("data");
  }

  JsonNode get(String route) throws Exception { return send("GET", "/api/v1/" + route, null, null, 200); }
  JsonNode worker(String route, JsonNode body) throws Exception { return send("POST", "/internal/v1/" + route, body, null, 200); }
  void register(String... capabilities) throws Exception {
    ObjectNode body = Json.obj().put("workerId", WORKER);
    body.set("capabilities", Json.M.valueToTree(capabilities));
    worker("workers/register", body);
  }

  byte[] image(String format) throws Exception {
    BufferedImage image = new BufferedImage(12, 8, format.equals("PNG") ? BufferedImage.TYPE_INT_ARGB : BufferedImage.TYPE_INT_RGB);
    for (int y = 0; y < 8; y++) for (int x = 0; x < 12; x++) image.setRGB(x, y, (x == 0 ? 0 : 0x80000000) | 0x336699);
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    assertTrue(ImageIO.write(image, format, bytes));
    return bytes.toByteArray();
  }

  JsonNode complete(JsonNode claimed) throws Exception {
    String type = claimed.at("/job/type").asText();
    String format = type.equals("EXPORT") ? claimed.at("/job/request/options/format").asText() : "PNG";
    ObjectNode body = Json.obj().put("attemptId", claimed.get("attemptId").asText()).put("leaseToken", claimed.get("leaseToken").asText());
    ArrayNode outputs = body.putArray("outputs");
    for (String role : type.equals("INGEST") ? List.of("THUMBNAIL", "PROXY") : List.of(type)) {
      byte[] bytes = image(format);
      String key = claimed.get("outputPrefix").asText() + role + (format.equals("PNG") ? ".png" : ".jpg");
      store.prepare(key);
      Files.write(store.resolve(key), bytes);
      outputs.add(Json.obj().put("role", role).put("tempKey", key).put("sha256", Json.hash(bytes))
          .put("size", bytes.length).put("mime", format.equals("PNG") ? "image/png" : "image/jpeg").put("width", 12).put("height", 8));
    }
    ObjectNode metrics = body.putObject("metrics");
    if (type.equals("INGEST")) metrics.putObject("metadata").put("width", 12).put("height", 8)
        .put("format", "PNG").put("orientation", 1).put("isRaw", false);
    return worker("jobs/" + claimed.at("/job/id").asText() + "/complete", body);
  }

  JsonNode readyPhoto() throws Exception {
    register("INGEST", "PREVIEW", "EXPORT");
    String project = send("POST", "/api/v1/projects", Json.obj().put("name", "R5 isolated HTTP test"), null, 201).get("id").asText();
    String boundary = "R5Boundary";
    ByteArrayOutputStream body = new ByteArrayOutputStream();
    body.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"files\"; filename=\"r5.png\"\r\nContent-Type: image/png\r\n\r\n").getBytes(StandardCharsets.UTF_8));
    body.write(image("PNG"));
    body.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
    Response imported = raw("POST", "/api/v1/projects/" + project + "/imports", body.toByteArray(), "multipart/form-data; boundary=" + boundary, null);
    assertEquals(202, imported.status(), new String(imported.body(), StandardCharsets.UTF_8));
    JsonNode claimed = worker("jobs/claim", Json.obj().put("workerId", WORKER));
    assertEquals("INGEST", claimed.at("/job/type").asText());
    complete(claimed);
    return get("photos/" + imported.json().at("/data/photoIds/0").asText());
  }

  ObjectNode edits(JsonNode photo) {
    ObjectNode recipe = (ObjectNode) photo.at("/currentRevision/recipe").deepCopy();
    recipe.set("localAdjustments", R4RecipeTest.recipe().get("localAdjustments"));
    recipe.set("background", R4RecipeTest.recipe().get("background"));
    ArrayNode points = ((ObjectNode) recipe.get("geometry")).putArray("manualControlPoints");
    points.add(R5RecipeTest.point("warp-live"));
    points.add(R5RecipeTest.point("warp-disabled").put("enabled", false).put("dx", -.15).put("dy", 0).put("radius", .5));
    points.add(R5RecipeTest.point("warp-zero").put("x", 0).put("y", 1).put("strength", 0));
    points.add(R5RecipeTest.point("warp-still").put("dx", 0).put("dy", 0));
    return recipe;
  }

  ObjectNode body(JsonNode photo, JsonNode recipe, boolean draft) {
    ObjectNode body = Json.obj().put(draft ? "basisRevisionId" : "parentId", photo.get("currentRevisionId").asText());
    body.set("recipe", recipe);
    if (draft) body.put("draftHash", "r5-draft").put("maxEdge", 800);
    else body.put("label", "R5 manual reshape");
    return body;
  }

  JsonNode save(JsonNode photo, JsonNode recipe) throws Exception {
    return send("POST", "/api/v1/photos/" + photo.get("id").asText() + "/revisions", body(photo, recipe, false), photo.get("version").asText(), 201);
  }

  JsonNode move(JsonNode photo, String revision) throws Exception {
    return send("PUT", "/api/v1/photos/" + photo.get("id").asText() + "/current-revision",
        Json.obj().put("revisionId", revision), photo.get("version").asText(), 200).get("photo");
  }

  Map<String, Object> snapshot(String photo) {
    Map<String, Object> result = new LinkedHashMap<>();
    for (String table : List.of("photo_asset", "edit_revision", "job", "job_attempt", "export_batch", "export_item", "artifact", "file_blob"))
      result.put(table, db.query("SELECT * FROM " + table + " ORDER BY rowid"));
    result.put("sourceHash", store.hash(store.resolve(Catalog.s(context.getBean(Catalog.class).row(photo), "storage_key"))));
    return result;
  }

  @Test
  void invalidSaveAndDraftRequestsLeaveHistoryJobsAndOriginalUntouched() throws Exception {
    JsonNode photo = readyPhoto(); String id = photo.get("id").asText();
    List<ObjectNode> badRecipes = new ArrayList<>();
    for (String key : List.of("id", "kind", "version", "enabled", "x", "y", "dx", "dy", "radius", "strength")) {
      ObjectNode bad = edits(photo); R5RecipeTest.first(bad).remove(key); badRecipes.add(bad);
    }
    for (JsonNode value : List.of(TextNode.valueOf(""), TextNode.valueOf(" \t\n"), TextNode.valueOf("\u00a0\u3000"), TextNode.valueOf("x".repeat(101)))) {
      ObjectNode bad = edits(photo); R5RecipeTest.first(bad).set("id", value); badRecipes.add(bad);
    }
    for (String key : List.of("x", "y", "dx", "dy", "radius", "strength")) {
      ObjectNode bad = edits(photo); R5RecipeTest.first(bad).put("enabled", false).put("strength", 0).put(key, true); badRecipes.add(bad);
    }
    ObjectNode extra = edits(photo); R5RecipeTest.first(extra).put("automatic", true); badRecipes.add(extra);
    ObjectNode future = edits(photo); ((ObjectNode) future.get("geometry")).put("futureWarp", 1); badRecipes.add(future);
    ObjectNode missing = edits(photo); ((ObjectNode) missing.get("geometry")).remove("targets"); badRecipes.add(missing);
    ObjectNode wrongContainer = edits(photo); ((ObjectNode) wrongContainer.get("geometry")).putNull("manualControlPoints"); badRecipes.add(wrongContainer);
    ObjectNode wrongKind = edits(photo); R5RecipeTest.first(wrongKind).put("kind", "SCALE"); badRecipes.add(wrongKind);
    ObjectNode wrongVersion = edits(photo); R5RecipeTest.first(wrongVersion).put("version", 1.0); badRecipes.add(wrongVersion);
    ObjectNode duplicate = edits(photo); ((ObjectNode) duplicate.at("/geometry/manualControlPoints/1")).put("id", "warp-live"); badRecipes.add(duplicate);
    ObjectNode overBudget = edits(photo); ArrayNode points = ((ObjectNode) overBudget.get("geometry")).putArray("manualControlPoints");
    for (int i = 0; i < 17; i++) points.add(R5RecipeTest.point("p-" + i).put("enabled", false).put("strength", 0));
    badRecipes.add(overBudget);
    for (boolean enabled : List.of(true, false)) {
      ObjectNode bad = edits(photo); R5RecipeTest.first(bad).put("enabled", enabled).put("strength", 0).put("dx", .08).put("dy", .08).put("radius", .2); badRecipes.add(bad);
      bad = edits(photo); R5RecipeTest.first(bad).put("enabled", enabled).put("dx", .15).put("dy", .01).put("radius", .5); badRecipes.add(bad);
    }
    Map<String, Object> before = snapshot(id);
    for (ObjectNode invalid : badRecipes) for (boolean draft : List.of(false, true)) {
      Response response = raw("POST", "/api/v1/photos/" + id + (draft ? "/draft-previews" : "/revisions"),
          Json.str(body(photo, invalid, draft)).getBytes(StandardCharsets.UTF_8), "application/json", photo.get("version").asText());
      assertEquals(400, response.status(), response.json().toString());
      assertEquals("INVALID_REQUEST", response.json().at("/error/code").asText());
      assertTrue(response.json().at("/error/message").asText().contains("geometry"), response.json().toString());
      assertEquals(before, snapshot(id));
    }
    for (boolean draft : List.of(false, true)) {
      ObjectNode targets = edits(photo); ((ObjectNode) targets.get("geometry")).putArray("targets").add(Json.obj().put("face", "future"));
      String route = "/api/v1/photos/" + id + (draft ? "/draft-previews" : "/revisions");
      Response unsupported = raw("POST", route, Json.str(body(photo, targets, draft)).getBytes(StandardCharsets.UTF_8), "application/json", photo.get("version").asText());
      assertEquals(400, unsupported.status()); assertEquals("UNSUPPORTED_FEATURE", unsupported.json().at("/error/code").asText());
      assertEquals(before, snapshot(id));
      String valid = Json.str(body(photo, edits(photo), draft));
      for (String invalidJson : List.of(valid.replace("\"strength\":0.5", "\"strength\":0.5,\"strength\":0.8"),
          valid.replace("\"dx\":0.03", "\"dx\":1e999"), valid + " {}")) {
        assertNotEquals(valid, invalidJson);
        Response response = raw("POST", route, invalidJson.getBytes(StandardCharsets.UTF_8), "application/json", photo.get("version").asText());
        assertEquals(400, response.status()); assertEquals(before, snapshot(id));
      }
    }
    db.validate();
  }

  @Test
  void saveRestartRestoreAndFrozenPreviewPngJpegJobsKeepExactOrderedGeometry() throws Exception {
    JsonNode initial = readyPhoto(); String id = initial.get("id").asText();
    String originalHash = snapshot(id).get("sourceHash").toString();
    ObjectNode input = edits(initial);
    ((ObjectNode) input.get("source")).put("photoId", "spoof").put("originalSha256", "spoof").put("orientation", 8);
    JsonNode saved = save(initial, input), photo = saved.get("photo"), frozen = saved.at("/revision/recipe");
    assertEquals(id, frozen.at("/source/photoId").asText());
    assertEquals(originalHash, frozen.at("/source/originalSha256").asText());
    assertEquals(1, frozen.at("/source/orientation").asInt());
    assertEquals(4, frozen.at("/geometry/manualControlPoints").size());
    assertEquals("LOCAL_RETOUCH", frozen.at("/localAdjustments/0/kind").asText());
    assertEquals("SOLID", frozen.at("/background/mode").asText());
    assertEquals(Json.hash(Json.canonical(frozen)), saved.at("/revision/recipeHash").asText());
    String revision = photo.get("currentRevisionId").asText();
    JsonNode draft = send("POST", "/api/v1/photos/" + id + "/draft-previews", body(photo, input, true), photo.get("version").asText(), 202);
    JsonNode formal = send("POST", "/api/v1/photos/" + id + "/previews", Json.obj().put("revisionId", revision).put("maxEdge", 800), null, 202);
    assertEquals(draft.get("renderKey"), formal.get("renderKey"));
    assertEquals(Json.hash(Json.canonical(frozen) + "|800|8bit-srgb-cpu-m1"), draft.get("renderKey").asText());
    Map<String, JsonNode> frozenRequests = new LinkedHashMap<>();
    for (JsonNode preview : List.of(draft, formal)) frozenRequests.put(preview.get("jobId").asText(), get("jobs/" + preview.get("jobId").asText()).get("request"));
    for (String format : List.of("PNG", "JPEG")) {
      ObjectNode export = Json.obj().put("projectId", photo.get("projectId").asText());
      export.putArray("items").add(Json.obj().put("photoId", id).put("revisionId", revision));
      export.putObject("options").put("format", format).put("quality", 91);
      JsonNode batch = send("POST", "/api/v1/export-batches", export, null, 202);
      String job = batch.at("/items/0/jobId").asText(); frozenRequests.put(job, get("jobs/" + job).get("request"));
    }
    for (JsonNode request : frozenRequests.values()) assertEquals(frozen, request.get("recipe"));
    R5RecipeTest.first(input).put("dx", -.04).put("dy", .03).put("strength", .8);
    JsonNode later = save(photo, input).get("photo"); String laterRevision = later.get("currentRevisionId").asText();
    close(); open();
    assertEquals(laterRevision, get("photos/" + id).get("currentRevisionId").asText());
    assertEquals(3, get("photos/" + id + "/revisions").get("items").size());
    JsonNode restored = move(get("photos/" + id), revision);
    assertEquals(frozen, restored.at("/currentRevision/recipe"));
    assertEquals(saved.at("/revision/recipeHash"), restored.at("/currentRevision/recipeHash"));
    move(restored, laterRevision); register("INGEST", "PREVIEW", "EXPORT");
    Set<String> completed = new HashSet<>();
    for (int i = 0; i < frozenRequests.size(); i++) {
      JsonNode claimed = worker("jobs/claim", Json.obj().put("workerId", WORKER));
      String job = claimed.at("/job/id").asText(); assertTrue(completed.add(job));
      assertTrue(frozenRequests.containsKey(job)); assertEquals(frozenRequests.get(job), claimed.at("/job/request"));
      assertEquals(revision, claimed.at("/job/revisionId").asText());
      JsonNode done = complete(claimed); assertEquals("SUCCEEDED", done.get("state").asText());
      JsonNode artifact = done.at("/artifacts/0");
      Response downloaded = raw("GET", "/api/v1/artifacts/" + artifact.get("id").asText() + "/content", new byte[0], "application/json", null);
      assertEquals(200, downloaded.status()); assertEquals(artifact.get("sha256").asText(), Json.hash(downloaded.body()));
      BufferedImage decoded = ImageIO.read(new ByteArrayInputStream(downloaded.body()));
      assertEquals(12, decoded.getWidth()); assertEquals(8, decoded.getHeight());
      assertEquals(artifact.get("mime").asText().equals("image/png"), decoded.getColorModel().hasAlpha());
    }
    assertEquals(frozenRequests.keySet(), completed);
    assertEquals(laterRevision, get("photos/" + id).get("currentRevisionId").asText());
    assertEquals(originalHash, snapshot(id).get("sourceHash")); db.validate();
  }

  @Test
  void disableZeroStrengthClearUndoAndRedoKeepGeometryAndOtherEdits() throws Exception {
    JsonNode initial = readyPhoto(); String id = initial.get("id").asText(); ObjectNode input = edits(initial);
    R5RecipeTest.first(input).put("enabled", false).put("strength", 0);
    JsonNode saved = save(initial, input), current = saved.get("photo"); String revision = current.get("currentRevisionId").asText();
    assertEquals(4, saved.at("/revision/recipe/geometry/manualControlPoints").size());
    ((ObjectNode) input.get("geometry")).putArray("manualControlPoints");
    JsonNode cleared = save(current, input).get("photo");
    assertTrue(cleared.at("/currentRevision/recipe/geometry/manualControlPoints").isEmpty());
    for (String key : List.of("localAdjustments", "background", "framing", "colorNodes"))
      assertEquals(saved.at("/revision/recipe/" + key), cleared.at("/currentRevision/recipe/" + key));
    JsonNode undone = move(cleared, revision); assertEquals(saved.at("/revision/recipe"), undone.at("/currentRevision/recipe"));
    JsonNode redone = move(undone, cleared.get("currentRevisionId").asText());
    assertTrue(redone.at("/currentRevision/recipe/geometry/manualControlPoints").isEmpty());
    assertEquals(3, get("photos/" + id + "/revisions").get("items").size());
    ObjectNode legacy = (ObjectNode) redone.at("/currentRevision/recipe").deepCopy(); legacy.remove("geometry");
    JsonNode legacySaved = save(redone, legacy);
    assertEquals(cleared.at("/currentRevision/recipeHash"), legacySaved.at("/revision/recipeHash"));
    assertEquals(Json.read("{\"targets\":[],\"manualControlPoints\":[]}"), legacySaved.at("/revision/recipe/geometry"));
  }

  @Test
  void draftRenderKeysTrackPointOrderAndStrengthAndStaleWritesAreAtomic() throws Exception {
    JsonNode photo = readyPhoto(); String id = photo.get("id").asText(); ObjectNode input = edits(photo);
    JsonNode original = send("POST", "/api/v1/photos/" + id + "/draft-previews", body(photo, input, true), photo.get("version").asText(), 202);
    ArrayNode points = (ArrayNode) input.at("/geometry/manualControlPoints");
    points.add(R5RecipeTest.point("second-live").put("dx", -.03));
    JsonNode added = send("POST", "/api/v1/photos/" + id + "/draft-previews", body(photo, input, true), photo.get("version").asText(), 202);
    JsonNode first = points.remove(0); points.add(first);
    JsonNode reordered = send("POST", "/api/v1/photos/" + id + "/draft-previews", body(photo, input, true), photo.get("version").asText(), 202);
    ((ObjectNode) points.get(points.size() - 1)).put("strength", 0);
    JsonNode zero = send("POST", "/api/v1/photos/" + id + "/draft-previews", body(photo, input, true), photo.get("version").asText(), 202);
    assertEquals(4, Set.of(original.get("renderKey").asText(), added.get("renderKey").asText(), reordered.get("renderKey").asText(), zero.get("renderKey").asText()).size());
    assertEquals(1, get("photos/" + id + "/revisions").get("items").size());
    save(photo, input); Map<String, Object> before = snapshot(id);
    for (boolean draft : List.of(false, true)) {
      Response stale = raw("POST", "/api/v1/photos/" + id + (draft ? "/draft-previews" : "/revisions"),
          Json.str(body(photo, input, draft)).getBytes(StandardCharsets.UTF_8), "application/json", photo.get("version").asText());
      assertEquals(409, stale.status()); assertEquals("VERSION_CONFLICT", stale.json().at("/error/code").asText());
      assertEquals(before, snapshot(id));
    }
  }

  JsonNode capability(String id) throws Exception {
    for (JsonNode tool : get("system/capabilities").get("tools")) if (tool.get("toolId").asText().equals(id)) return tool;
    throw new AssertionError("Missing capability " + id);
  }

  @Test
  void manualReshapeRequiresPreviewAndExportWithoutEnablingPlannedFeatures() throws Exception {
    assertEquals("NOT_CONFIGURED", capability("MANUAL_RESHAPE").get("availability").asText());
    register("PREVIEW"); assertEquals("NOT_CONFIGURED", capability("MANUAL_RESHAPE").get("availability").asText());
    register("EXPORT"); assertEquals("NOT_CONFIGURED", capability("MANUAL_RESHAPE").get("availability").asText());
    register("PREVIEW", "EXPORT"); JsonNode manual = capability("MANUAL_RESHAPE");
    assertEquals("IMPLEMENTED", manual.get("implementationState").asText()); assertEquals("READY", manual.get("availability").asText());
    assertTrue(manual.get("reason").asText().contains("手动液化")); assertTrue(manual.get("reason").asText().contains("不自动识别人脸"));
    assertEquals(Json.M.createArrayNode().add(2), manual.get("supportedRecipeVersions"));
    assertEquals(Json.M.createArrayNode().add("CPU"), manual.get("executorKinds"));
    for (String blocked : List.of("AI_BEAUTIFY", "AI_BACKGROUND", "AI_ERASE", "LAYERS", "TILES_100")) {
      assertEquals("PLANNED", capability(blocked).get("implementationState").asText());
      assertEquals("BLOCKED", capability(blocked).get("availability").asText());
    }
    for (String color : List.of("ADVANCED_COLOR", "CURVES", "HSL")) {
      assertEquals("IMPLEMENTED", capability(color).get("implementationState").asText());
      assertEquals("NOT_CONFIGURED", capability(color).get("availability").asText());
    }
    assertEquals("READY", capability("LOCAL_RETOUCH").get("availability").asText());
  }
}

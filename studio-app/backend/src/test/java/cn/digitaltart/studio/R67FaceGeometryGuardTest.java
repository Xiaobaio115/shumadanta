package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.file.Path;
import javax.imageio.ImageIO;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.web.MockMultipartFile;

/** Archived R66 mesh and target arrays. A generated PNG replaces the source pixels for admission tests. */
class R67FaceGeometryGuardTest {
  private static final String SAFE = "accepted-3-NOSE_WIDTH";
  private static final String REF = "faceLandmarksJobId";
  @TempDir Path temp;
  private final FaceDetectionIntegrationTest h = new FaceDetectionIntegrationTest();
  private JsonNode fixture;
  private String photo, project, job, otherPhoto, sourceHash;
  private static byte[] image;

  @BeforeAll static void generateSource() throws Exception {
    // Preserve the original canvas, including FAST rounding. No sample image or worker is required.
    var bytes = new ByteArrayOutputStream();
    assertTrue(ImageIO.write(new BufferedImage(3088, 2316, BufferedImage.TYPE_BYTE_GRAY), "png", bytes));
    image = bytes.toByteArray();
  }

  @BeforeEach void open() throws Exception {
    h.temp = temp;
    h.setup();
    try (var data = getClass().getResourceAsStream("/r67/faces.json")) {
      fixture = Json.M.readTree(Objects.requireNonNull(data));
    }
    h.register("mesh", R11FaceLandmarksIntegrationTest.CAPS, List.of("PNG"));
    h.register("renderer", List.of("PREVIEW", "EXPORT", "PARAMETRIC_RESHAPE"), List.of("PNG"));
    project = h.tree(h.catalog.createProject(Json.obj().put("name", "R67"))).get("id").asText();
    ObjectNode detection = (ObjectNode) fixture.get("faceDetection");
    assertEquals("a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c", detection.get("sourceSha256").asText());
    sourceHash = Json.hash(image);
    detection.put("sourceSha256", sourceHash); // Only this field changes in the archived detection.
    var file = new MockMultipartFile("files", "r67.png", "image/png", image);
    photo = h.tree(h.catalog.imports(project, List.of(file), "R67", Json.id())).at("/photoIds/0").asText();
    JsonNode ingest = h.fixture.claim();
    ObjectNode completion = h.fixture.completion(ingest);
    ((ObjectNode) completion.at("/metrics/metadata")).put("width", 3088).put("height", 2316).put("format", "PNG");
    h.jobs.complete(h.id(ingest), completion);
    otherPhoto = h.photoId;
    h.photoId = photo;
    job = completeDetection(fixture.get("faceDetection"));
  }

  @AfterEach void close() throws Exception { h.close(); }

  private String completeDetection(JsonNode detection) {
    String id = h.tree(h.detection.createLandmarks(photo, Json.obj())).get("jobId").asText();
    JsonNode claim = h.claim("mesh");
    assertEquals(id, h.id(claim));
    ObjectNode body = h.fixture.credentials(claim);
    body.putArray("outputs");
    body.putObject("metrics").put("decoderVersion", "cpu-m1").put("analysisMs", 1).set("faceDetection", detection);
    h.jobs.complete(id, body);
    return id;
  }

  private ObjectNode recipe(String name) {
    ObjectNode r = h.fixture.recipes.defaults(photo, sourceHash, 1);
    ((ObjectNode) r.get("geometry")).set("targets", fixture.get("targets").get(name).deepCopy());
    return r;
  }

  private static ArrayNode targets(JsonNode r) { return (ArrayNode) r.at("/geometry/targets"); }
  private static ObjectNode active(JsonNode r) {
    for (JsonNode t : targets(r)) if (t.get("amount").asDouble() != 0) return (ObjectNode) t;
    throw new AssertionError("expected active target");
  }

  private String basis() { return Catalog.s(h.catalog.row(photo), "current_revision_id"); }
  private String version() { return Catalog.s(h.catalog.row(photo), "version"); }
  private String route() { return "/api/v1/photos/" + photo; }
  private JsonNode submit(JsonNode r, String ref, String mode, int status) throws Exception {
    boolean save = mode.equals("save");
    ObjectNode body = Json.obj().put(save ? "parentId" : "basisRevisionId", basis());
    if (!save) body.put("previewQuality", mode).put("maxEdge", mode.equals("FAST") ? 64 : 1600);
    if (ref != null) body.put(REF, ref);
    body.set("recipe", r);
    return h.send(h.postJson(route() + (save ? "/revisions" : "/draft-previews"), body)
        .header("If-Match", version()), status);
  }

  private JsonNode request(String id) {
    return Json.read(Catalog.s(h.db.required("SELECT request_json FROM job WHERE id=?", id), "request_json"));
  }

  private void reject(JsonNode r, String ref, String reason) throws Exception {
    var before = h.contentSnapshot();
    int jobs = h.count("job");
    for (String mode : List.of("EXACT", "FAST", "save")) {
      JsonNode response = submit(r, ref, mode, 400);
      assertTrue(response.at("/error/message").asText().contains(reason), response::toString);
      assertEquals(before, h.contentSnapshot());
      assertEquals(jobs, h.count("job"));
    }
  }

  private void accept(JsonNode r, String ref) throws Exception {
    JsonNode expected = h.catalog.normalize(r, h.catalog.row(photo));
    String parent = basis();
    for (String mode : List.of("EXACT", "FAST")) {
      String id = submit(r, ref, mode, 202).at("/data/jobId").asText();
      JsonNode queued = request(id);
      assertEquals(mode, queued.get("previewQuality").asText());
      assertEquals(expected, queued.get("recipe"));
      assertFalse(queued.has(REF));
      assertEquals(parent, basis());
    }
    JsonNode revision = submit(r, ref, "save", 201).at("/data/revision");
    assertEquals(expected, revision.get("recipe"));
    assertEquals(Json.hash(Json.canonical(expected)), revision.get("recipeHash").asText());
    assertEquals(revision.get("id").asText(), basis());
  }

  @ParameterizedTest(name = "{0}")
  @ValueSource(strings = {"accepted-1-CHIN_LENGTH", "accepted-2-JAW_WIDTH", SAFE, "accepted-4-EYE_WIDTH",
      "accepted-5-FACE_WIDTH", "accepted-6-EYE_HEIGHT", "accepted-3-EYE_HEIGHT"})
  void positive(String name) throws Exception {
    ObjectNode r = recipe(name);
    reject(r, null, REF);
    accept(r, job);
  }

  @ParameterizedTest(name = "{0}")
  @ValueSource(strings = {"direct-3-FACE_WIDTH", "direct-1-FACE_WIDTH"})
  void neighbor(String name) throws Exception {
    reject(recipe(name), job, name.startsWith("direct-3") ? "锚点归属" : "采样范围可能触及邻脸");
  }

  @Test void onlyTheNamedSuccessfulAttemptOnTheSamePhotoCounts() throws Exception {
    ObjectNode r = recipe(SAFE);
    String missing = "已成功的精细定位任务";
    reject(r, " ", REF);
    reject(r, Json.id(), missing);
    h.db.execute("UPDATE job SET photo_id=? WHERE id=?", otherPhoto, job);
    reject(r, job, missing);
    h.db.execute("UPDATE job SET photo_id=?,state='FAILED' WHERE id=?", photo, job);
    reject(r, job, missing);
    h.db.execute("UPDATE job SET state='SUCCEEDED' WHERE id=?", job);
    h.db.execute("UPDATE job_attempt SET state='FAILED' WHERE job_id=?", job);
    reject(r, job, missing);
    h.db.execute("UPDATE job_attempt SET state='SUCCEEDED' WHERE job_id=?", job);
    h.db.execute("UPDATE job SET request_json=json_set(request_json,'$.analysisVersion',?) WHERE id=?", FaceDetection.VERSION, job);
    reject(r, job, missing);
    h.db.execute("UPDATE job SET request_json=json_set(request_json,'$.analysisVersion',?) WHERE id=?", FaceDetection.LANDMARKS_VERSION, job);
    String incomplete = completeDetection(((ObjectNode) fixture.get("faceDetection").deepCopy()).put("skippedFaces", 1));
    reject(r, incomplete, "缺少完整定位");
    accept(r, job); // A newer incomplete job must not replace the selected proof.
  }

  @Test void conflictsAndStoredSourceOrModelMismatch() throws Exception {
    ObjectNode r = recipe(SAFE);
    for (String key : List.of("photoId", "originalSha256", "orientation")) {
      ObjectNode bad = r.deepCopy();
      ((ObjectNode) bad.get("source")).put(key, "different");
      reject(bad, job, "来源");
    }
    for (String key : List.of("sourceSha256", "modelSha256", "width")) {
      ObjectNode metrics = Json.obj().put("decoderVersion", "cpu-m1").put("analysisMs", 1);
      ObjectNode detection = fixture.get("faceDetection").deepCopy();
      if (key.equals("width")) detection.put(key, 3050); else detection.put(key, "0".repeat(64));
      metrics.set("faceDetection", detection);
      h.db.execute("UPDATE job_attempt SET metrics_json=? WHERE job_id=?", Json.str(metrics), job);
      reject(r, job, key.equals("width") ? "尺寸" : "hash");
    }
  }

  @Test void strictOuterFieldAndBaseline() throws Exception {
    ObjectNode r = recipe(SAFE);
    for (boolean save : List.of(false, true)) {
      String path = route() + (save ? "/revisions" : "/draft-previews");
      String field = save ? "parentId" : "basisRevisionId";
      ObjectNode body = Json.obj().put(field, basis()).put(REF, 1);
      body.set("recipe", r);
      assertTrue(h.send(h.postJson(path, body).header("If-Match", version()), 400).at("/error/message").asText().contains(REF));
      body.put(REF, job).put(field, Json.id());
      h.send(h.postJson(path, body).header("If-Match", version()), 409);
      body.put(field, basis());
      h.send(h.postJson(path, body).header("If-Match", "0"), 409);
    }
    reject(r.put(REF, job), null, "不支持字段");
  }

  private String historical(ObjectNode r) {
    // Emulate a version written before this guard. It has no stored task reference.
    String id = h.catalog.insertRevision(photo, basis(), h.catalog.normalize(r, h.catalog.row(photo)), "历史");
    h.catalog.moveRevision(photo, Json.obj().put("revisionId", id), version());
    return id;
  }

  @Test void savedReplayExportAndRecolorSurviveWithoutProof() throws Exception {
    String initial = basis();
    ObjectNode r = recipe(SAFE);
    String old = historical(r);
    JsonNode expected = h.catalog.renderableRevision(photo, old);
    h.db.execute("UPDATE job SET state='FAILED' WHERE id=?", job);
    h.catalog.moveRevision(photo, Json.obj().put("revisionId", initial), version());
    reject(r, null, REF); // A different revision in history is not the current baseline.
    String preview = h.send(h.postJson(route() + "/previews", Json.obj().put("revisionId", old)), 202).at("/data/jobId").asText();
    assertEquals(expected, request(preview).get("recipe"));
    ObjectNode batch = Json.obj().put("projectId", project);
    batch.putArray("items").addObject().put("photoId", photo).put("revisionId", old);
    batch.putObject("options").put("format", "PNG");
    String export = h.tree(h.catalog.exportBatch(batch, Json.id())).at("/items/0/jobId").asText();
    assertEquals(expected, request(export).get("recipe"));
    h.catalog.moveRevision(photo, Json.obj().put("revisionId", old), version());
    ((ObjectNode) r.at("/colorNodes/0/params")).put("exposureEv", 1);
    accept(r, null);
    assertEquals(expected, h.catalog.renderableRevision(photo, old));
  }

  @Test void editsAndReactivationNeedProofEvenForLowStrengthOrCalibratedAnchors() throws Exception {
    ObjectNode r = recipe(SAFE);
    historical(r);
    ObjectNode renamed = r.deepCopy();
    active(renamed).put("id", "changed");
    reject(renamed, null, REF);
    ObjectNode regrouped = r.deepCopy();
    active(regrouped).put("groupId", "unknown");
    reject(regrouped, null, REF);
    reject(regrouped, job, "目标与当前人物不匹配");
    ObjectNode calibrated = r.deepCopy();
    ArrayNode anchor = (ArrayNode) active(calibrated).at("/anchors/0");
    anchor.set(0, DoubleNode.valueOf(anchor.get(0).asDouble() + .0001));
    reject(calibrated, null, REF);
    accept(calibrated, job);
    ObjectNode op = active(calibrated);
    op.put("amount", .01);
    reject(calibrated, null, REF);
    accept(calibrated, job);
    op.put("enabled", false);
    accept(calibrated, null);
    op.put("enabled", true);
    reject(calibrated, null, REF);
    op.put("amount", 0);
    accept(calibrated, null);
    op.put("amount", .01);
    reject(calibrated, null, REF);
  }

  @Test void orderAndAllRemainingFacesAreChecked() throws Exception {
    ObjectNode r = recipe(SAFE);
    ObjectNode second = active(recipe("accepted-3-EYE_HEIGHT"));
    targets(r).removeAll().add(active(recipe(SAFE))).add(second);
    accept(r, job);
    ArrayNode ops = targets(r);
    ops.add(ops.remove(0));
    reject(r, null, REF);
    accept(r, job);
    ops.remove(0);
    accept(r, null);
    ops.add(active(recipe("direct-1-FACE_WIDTH")));
    historical(r);
    active(r).put("amount", .02);
    reject(r, job, "采样范围可能触及邻脸");
  }

  @Test void historicalMixedOperationsCanOnlyStayOrDisappearWithoutProof() throws Exception {
    ObjectNode r = recipe(SAFE);
    ObjectNode body = active(recipe("accepted-5-FACE_WIDTH")).put("feature", "WAIST").put("groupId", "body");
    targets(r).add(body);
    reject(r, job, "混用");
    ArrayNode points = (ArrayNode) r.at("/geometry/manualControlPoints");
    ObjectNode manual = points.addObject().put("kind", "TRANSLATE").put("id", "p").put("version", 1)
        .put("x", .4).put("y", .4).put("dx", .01).put("dy", 0).put("radius", .1).put("strength", 1).put("enabled", true);
    historical(r);
    accept(r, null);
    manual.put("strength", .9);
    reject(r, job, "混用");
    manual.put("strength", 1);
    body.put("amount", .02);
    reject(r, job, "混用");
    body.put("enabled", false);
    accept(r, null);
    manual.put("strength", 0);
    accept(r, null);
    manual.put("strength", 1);
    reject(r, job, "混用");
    manual.put("dx", 0);
    active(r).put("amount", .05);
    accept(r, job);
    active(r).put("amount", 0);
    body.put("enabled", true);
    manual.put("dx", .01);
    accept(r, null);
  }

  @Test void allSixArchivedZeroSetsNeedNoProof() throws Exception {
    for (String name : List.of("accepted-1-CHIN_LENGTH", "accepted-2-JAW_WIDTH", SAFE, "accepted-4-EYE_WIDTH",
        "accepted-5-FACE_WIDTH", "accepted-6-EYE_HEIGHT")) {
      ObjectNode r = recipe(name);
      active(r).put("amount", 0);
      accept(r, null);
    }
  }

  private ObjectNode calibratedPair(String name, double left, double right) {
    ObjectNode op = active(recipe(name));
    ArrayNode anchors = op.putArray("anchors");
    anchors.addArray().add(left).add(.41);
    anchors.addArray().add(right).add(.41);
    return op;
  }

  @Test void fullSizeClearanceDoesNotGuaranteeThumbnailClearance() throws Exception {
    // Face 3 begins at x=0.61467. At full size clearance exceeds 200 px vs ~160 px
    // sampling radius. At 64x48 the gap is only 4.15 px vs ~4.64 px with interpolation.
    ObjectNode r = recipe(SAFE);
    targets(r).removeAll().add(calibratedPair("accepted-2-JAW_WIDTH", .438, .548));
    reject(r, job, "采样范围可能触及邻脸");
  }

  @Test void separateOwnersCannotSampleEachOthersDisplacement() throws Exception {
    ObjectNode r = recipe(SAFE);
    ObjectNode first = calibratedPair("accepted-2-JAW_WIDTH", .49, .54);
    ObjectNode second = calibratedPair(SAFE, .621, .662);
    targets(r).removeAll().add(first);
    accept(r, job);
    targets(r).removeAll().add(second);
    accept(r, job);
    targets(r).add(first);
    reject(r, job, "不同人物的五官采样范围重叠");
  }
}

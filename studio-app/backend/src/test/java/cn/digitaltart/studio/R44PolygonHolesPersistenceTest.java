package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.nio.file.*;
import java.util.Map;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** SQLite persistence and immutable render/download envelopes, using the existing fake image worker fixture. */
class R44PolygonHolesPersistenceTest {
  @TempDir Path temp;
  BackendIntegrationTest f;
  JsonNode photo;
  String photoId;

  @BeforeEach void setUp() throws Exception {
    f = new BackendIntegrationTest();
    f.temp = temp;
    f.setUp();
    photo = f.readyPhoto();
    photoId = photo.path("id").asText();
  }

  @AfterEach void close() throws Exception { if (f != null) f.close(); }
  JsonNode tree(Object value) { return f.tree(value); }

  ObjectNode recipe(ObjectNode mask) {
    ObjectNode recipe = (ObjectNode) photo.at("/currentRevision/recipe").deepCopy();
    ObjectNode layer = Json.obj().put("id", "selection").put("kind", "LOCAL_EXPOSURE")
        .put("version", 1).put("enabled", true).put("exposureEv", .5);
    layer.set("mask", mask);
    recipe.putArray("localAdjustments").add(layer);
    return recipe;
  }

  JsonNode save(JsonNode current, ObjectNode recipe) {
    ObjectNode request = Json.obj().put("parentId", current.path("currentRevisionId").asText());
    request.set("recipe", recipe);
    return tree(f.catalog.saveRevision(photoId, request, current.path("version").asText()));
  }

  JsonNode move(JsonNode current, String revisionId) {
    return tree(f.catalog.moveRevision(photoId, Json.obj().put("revisionId", revisionId),
        current.path("version").asText())).path("photo");
  }

  @Test void v1AndV2HistoryRoundTripAndHoleChangesParticipateInRecipeHashes() {
    JsonNode legacy = save(photo, recipe(R12RecipeTest.polygon()));
    String v1 = legacy.at("/revision/id").asText();
    ObjectNode withHole = recipe(R44PolygonHolesTest.mask());
    JsonNode saved = save(legacy.path("photo"), withHole);
    String v2 = saved.at("/revision/id").asText();
    JsonNode stored = Json.read(Catalog.s(f.db.required("SELECT recipe_json FROM edit_revision WHERE id=?", v2), "recipe_json"));
    assertEquals(withHole.at(R12RecipeTest.MASK), stored.at(R12RecipeTest.MASK));
    assertEquals(Json.hash(Json.canonical(stored)), f.db.required("SELECT recipe_hash FROM edit_revision WHERE id=?", v2).get("recipe_hash"));
    JsonNode undone = move(saved.path("photo"), v1);
    assertEquals(1, undone.at("/currentRevision/recipe" + R12RecipeTest.MASK + "/version").asInt());
    assertFalse(undone.at("/currentRevision/recipe" + R12RecipeTest.MASK).has("holes"));
    JsonNode redone = move(undone, v2);
    assertEquals(stored.at(R12RecipeTest.MASK), redone.at("/currentRevision/recipe" + R12RecipeTest.MASK));
    ObjectNode noHole = withHole.deepCopy();
    ((ObjectNode) noHole.at(R12RecipeTest.MASK)).putArray("holes");
    JsonNode changed = save(redone, noHole);
    assertNotEquals(saved.at("/revision/recipeHash"), changed.at("/revision/recipeHash"));
    assertEquals(stored, tree(f.catalog.revision(v2, photoId)).path("recipe"));
  }

  @Test void draftMovesAllContoursAndExportFreezesHolesWhileDownloadsVerifyBytes() throws Exception {
    ObjectNode original = recipe(R44PolygonHolesTest.mask());
    JsonNode saved = save(photo, original);
    String revisionId = saved.at("/revision/id").asText();
    JsonNode current = saved.path("photo");
    ObjectNode moved = original.deepCopy();
    ObjectNode movedMask = (ObjectNode) moved.at(R12RecipeTest.MASK);
    movedMask.put("inverted", true).put("feather", .04);
    translate((ArrayNode) movedMask.path("points"), .03, .02);
    for (JsonNode hole : movedMask.path("holes")) translate((ArrayNode) hole, .03, .02);
    ObjectNode draft = Json.obj().put("basisRevisionId", revisionId).put("draftHash", "hole-draft");
    draft.set("recipe", moved);
    JsonNode preview = tree(f.catalog.preview(photoId, draft, current.path("version").asText(), true));
    String previewId = preview.path("jobId").asText();
    JsonNode previewJob = tree(f.jobs.job(previewId));
    assertEquals(movedMask, previewJob.at("/request/recipe" + R12RecipeTest.MASK));
    assertEquals(original.at(R12RecipeTest.MASK), tree(f.catalog.revision(revisionId, photoId)).at("/recipe" + R12RecipeTest.MASK));

    ObjectNode export = Json.obj().put("projectId", photo.path("projectId").asText());
    export.putArray("items").add(Json.obj().put("photoId", photoId).put("revisionId", revisionId));
    export.putObject("options").put("format", "PNG");
    JsonNode batch = tree(f.catalog.exportBatch(export, Json.id()));
    String exportId = batch.at("/items/0/jobId").asText();
    save(current, moved);
    assertEquals(original.at(R12RecipeTest.MASK), tree(f.jobs.job(exportId)).at("/request/recipe" + R12RecipeTest.MASK));
    for (int i = 0; i < 2; i++) {
      JsonNode active = f.claim();
      String id = active.at("/job/id").asText();
      assertTrue(id.equals(previewId) || id.equals(exportId));
      JsonNode expected = id.equals(previewId) ? movedMask : original.at(R12RecipeTest.MASK);
      assertEquals(expected, active.at("/job/request/recipe" + R12RecipeTest.MASK));
      f.jobs.complete(id, f.completion(active));
    }
    JsonNode job = tree(f.jobs.job(exportId));
    assertEquals("SUCCEEDED", job.path("state").asText());
    String artifact = job.path("artifacts").get(0).path("id").asText();
    ApiController controller = new ApiController(f.catalog, f.jobs, new LocalSecurity("test-worker-token"), f.db, f.store);
    var response = controller.content(artifact);
    assertEquals(200, response.getStatusCode().value());
    assertTrue(response.getHeaders().getFirst("Content-Disposition").startsWith("attachment"));
    try (var input = response.getBody().getInputStream()) { assertArrayEquals(f.png(), input.readAllBytes()); }
    Map<String, Object> blob = f.db.required("SELECT b.* FROM file_blob b JOIN artifact a ON a.blob_id=b.id WHERE a.id=?", artifact);
    Path file = f.store.resolve(Catalog.s(blob, "storage_key"));
    byte[] bytes = Files.readAllBytes(file);
    bytes[bytes.length - 1] ^= 1;
    Files.write(file, bytes);
    ApiException error = assertThrows(ApiException.class, () -> controller.content(artifact));
    assertEquals(410, error.status);
    assertEquals("ARTIFACT_INTEGRITY_FAILED", error.code);
  }

  private static void translate(ArrayNode points, double x, double y) {
    for (JsonNode point : points) {
      ((ArrayNode) point).set(0, DoubleNode.valueOf(point.get(0).asDouble() + x));
      ((ArrayNode) point).set(1, DoubleNode.valueOf(point.get(1).asDouble() + y));
    }
  }

  @Test void invalidHoleCannotCreateRevisionOrDraftJob() {
    ObjectNode invalid = recipe(R44PolygonHolesTest.mask());
    ((ObjectNode) invalid.at(R12RecipeTest.MASK)).putArray("holes")
        .add(R15ObjectSelectionTest.points(.01, .01, .05, .01, .05, .05, .01, .05));
    assertEquals(400, assertThrows(ApiException.class, () -> save(photo, invalid)).status);
    ObjectNode draft = Json.obj().put("basisRevisionId", photo.path("currentRevisionId").asText())
        .put("draftHash", "invalid-hole");
    draft.set("recipe", invalid);
    assertEquals(400, assertThrows(ApiException.class,
        () -> f.catalog.preview(photoId, draft, photo.path("version").asText(), true)).status);
    assertEquals(1, tree(f.catalog.revisions(photoId)).path("items").size());
    assertEquals(photo.path("version"), tree(f.catalog.photo(photoId)).path("version"));
    assertEquals(0, Catalog.num(f.db.one("SELECT count(*) AS n FROM job WHERE photo_id=? AND type='PREVIEW'", photoId), "n"));
  }
}

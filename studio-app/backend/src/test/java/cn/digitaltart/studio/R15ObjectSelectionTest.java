package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.*;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** R15: rough polygon -> local GrabCut edge refinement is a distinct ANALYZE capability. */
class R15ObjectSelectionTest {
  @TempDir Path temp;
  Database db;
  Jobs jobs;

  @BeforeEach
  void setUp() throws Exception {
    Store store = new Store(temp.toString());
    db = new Database(store);
    Recipe recipes = new Recipe();
    Catalog catalog = new Catalog(db, store, recipes);
    jobs = new Jobs(db, catalog, store, recipes);
  }

  @AfterEach
  void close() throws Exception {
    if (db != null) db.close();
  }

  static ObjectNode registration(String... capabilities) {
    ObjectNode body = Json.obj().put("workerId", "r15-worker");
    ArrayNode caps = Json.M.createArrayNode();
    for (String capability : capabilities) caps.add(capability);
    body.set("capabilities", caps);
    body.putObject("runtime");
    body.set("decoders", Json.M.createArrayNode().add("PNG").add("JPEG"));
    return body;
  }

  static ObjectNode request(double... coordinates) {
    ObjectNode body = Json.obj().put("version", ObjectSelection.VERSION);
    ArrayNode points = body.putArray("points");
    for (int i = 0; i < coordinates.length; i += 2)
      points.addArray().add(coordinates[i]).add(coordinates[i + 1]);
    return body;
  }

  static ArrayNode points(double... coordinates) {
    ArrayNode points = Json.M.createArrayNode();
    for (int i = 0; i < coordinates.length; i += 2)
      points.addArray().add(coordinates[i]).add(coordinates[i + 1]);
    return points;
  }

  @Test void objectRefineRequiresAnalyze() {
    ApiException error = assertThrows(ApiException.class,
        () -> jobs.register(registration("OBJECT_REFINE")));
    assertEquals(400, error.status);
    assertTrue(error.getMessage().contains("OBJECT_REFINE"));
  }

  @Test void objectRefineRegistersWithAnalyze() {
    jobs.register(registration("ANALYZE", "OBJECT_REFINE"));
    assertTrue(jobs.supports("OBJECT_REFINE", null));
  }

  @Test void roughPolygonRequestIsValidatedStrictly() {
    ObjectSelection.validateRequest(request(.1, .1, .9, .1, .9, .9, .1, .9));
    assertThrows(ApiException.class, () -> ObjectSelection.validateRequest(request(.1, .1, .9, .1)));
    assertThrows(ApiException.class, () -> ObjectSelection.validateRequest(request(.1, .1, 1.2, .1, 1, .9)));
    assertThrows(ApiException.class, () -> ObjectSelection.validateRequest(request(.1, .1, .11, .1, .1, .11)));
    ObjectNode extra = request(.1, .1, .9, .1, .9, .9);
    extra.put("mask", "no");
    assertThrows(ApiException.class, () -> ObjectSelection.validateRequest(extra));
    ObjectNode wrong = request(.1, .1, .9, .1, .9, .9);
    wrong.put("version", "cpu-cull-v1");
    assertThrows(ApiException.class, () -> ObjectSelection.validateRequest(wrong));
  }

  @Test void workerResultMustMatchSourceAndStayInsideImage() {
    String sha = "a".repeat(64);
    Map<String, Object> photo = Catalog.map("sha256", sha,
        "metadata_json", "{\"width\":100,\"height\":80}");
    ObjectNode metrics = Json.obj().put("analysisMs", 12).put("decoderVersion", "cpu-m1");
    ObjectNode selection = Json.obj().put("version", ObjectSelection.VERSION)
        .put("sourceSha256", sha).put("width", 100).put("height", 80)
        .put("areaRatio", .2).put("iterations", 5).put("inputPointCount", 4);
    selection.set("points", points(.1, .1, .9, .1, .9, .9, .1, .9));
    metrics.set("objectSelection", selection);
    assertSame(selection, ObjectSelection.validate(metrics, photo));

    selection.set("points", points(.48, .48, .52, .48, .52, .52, .48, .52));
    selection.put("areaRatio", .0016);
    assertSame(selection, ObjectSelection.validate(metrics, photo));
    selection.put("areaRatio", .00001);
    assertThrows(ApiException.class, () -> ObjectSelection.validate(metrics, photo));
    selection.put("areaRatio", .0016);
    selection.put("sourceSha256", "b".repeat(64));
    assertThrows(ApiException.class, () -> ObjectSelection.validate(metrics, photo));
    selection.put("sourceSha256", sha);
    selection.put("areaRatio", 0);
    assertThrows(ApiException.class, () -> ObjectSelection.validate(metrics, photo));
    selection.put("areaRatio", .2);
    selection.set("points", points(.1, .1, 1.4, .1, .9, .9));
    assertThrows(ApiException.class, () -> ObjectSelection.validate(metrics, photo));
  }
}

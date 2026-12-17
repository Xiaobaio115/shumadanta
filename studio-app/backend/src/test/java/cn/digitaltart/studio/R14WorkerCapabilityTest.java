package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.*;
import java.nio.file.Path;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** M3: SUBJECT_SEGMENT is an explicit worker capability with render dependencies. */
class R14WorkerCapabilityTest {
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
    ObjectNode body = Json.obj().put("workerId", "m3-worker");
    ArrayNode caps = Json.M.createArrayNode();
    for (String capability : capabilities) caps.add(capability);
    body.set("capabilities", caps);
    body.putObject("runtime");
    body.set("decoders", Json.M.createArrayNode().add("PNG").add("JPEG"));
    return body;
  }

  @Test void subjectSegmentRegistersWithPreviewAndExport() {
    jobs.register(registration("INGEST", "PREVIEW", "EXPORT", "SUBJECT_SEGMENT"));
    assertTrue(jobs.supports("SUBJECT_SEGMENT", null));
  }

  @Test void subjectSegmentWithoutExportIsRejected() {
    ApiException error = assertThrows(ApiException.class,
        () -> jobs.register(registration("PREVIEW", "SUBJECT_SEGMENT")));
    assertEquals(400, error.status);
    assertTrue(error.getMessage().contains("SUBJECT_SEGMENT"));
  }
}

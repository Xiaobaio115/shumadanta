package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static cn.digitaltart.studio.R15ObjectSelectionTest.registration;
import static cn.digitaltart.studio.R46ObjectHintsValidationTest.request;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Set;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class R46ObjectHintsCapabilityTest {
  @TempDir Path temp;
  R15ObjectSelectionIntegrationTest f;

  @BeforeEach void setUp() throws Exception {
    f = new R15ObjectSelectionIntegrationTest();
    f.temp = temp;
    f.setUp();
  }
  @AfterEach void close() throws Exception { if (f != null) f.close(); }

  @ParameterizedTest @ValueSource(strings = {"ANALYZE", "OBJECT_REFINE", "both"})
  void hintsRegistrationRequiresBothDependencies(String missing) {
    ObjectNode body = switch (missing) {
      case "ANALYZE" -> registration("OBJECT_REFINE", "OBJECT_REFINE_HINTS");
      case "OBJECT_REFINE" -> registration("ANALYZE", "OBJECT_REFINE_HINTS");
      default -> registration("OBJECT_REFINE_HINTS");
    };
    ApiException error = assertThrows(ApiException.class, () -> f.jobs.register(body));
    assertEquals(400, error.status);
    assertTrue(error.getMessage().contains("OBJECT_REFINE_HINTS"));
    assertFalse(f.jobs.supports("OBJECT_REFINE_HINTS", null));
  }

  @ParameterizedTest @ValueSource(strings = {"oldWorker", "wrongDecoder", "noDecoders", "stale", "missingDependency", "splitCapabilities"})
  void v3CreationRequiresOneLiveCapableWorkerForTheSourceDecoder(String scenario) {
    ObjectNode capable = registration("ANALYZE", "OBJECT_REFINE", "OBJECT_REFINE_HINTS").put("workerId", "hint-worker");
    if (!"oldWorker".equals(scenario)) {
      if ("wrongDecoder".equals(scenario)) capable.putArray("decoders").add("RAW");
      if ("noDecoders".equals(scenario)) capable.putArray("decoders");
      f.jobs.register(capable);
      WorkerRegistry.Worker worker = f.jobs.workers.get("hint-worker");
      if ("stale".equals(scenario)) f.jobs.workers.put("hint-worker", new WorkerRegistry.Worker(
          worker.capabilities(), worker.runtime(), worker.decoders(), Instant.now().minusSeconds(60)));
      if ("missingDependency".equals(scenario) || "splitCapabilities".equals(scenario))
        f.jobs.workers.put("hint-worker", new WorkerRegistry.Worker(Set.of("ANALYZE", "OBJECT_REFINE_HINTS"),
            worker.runtime(), worker.decoders(), Instant.now()));
      if ("splitCapabilities".equals(scenario)) f.jobs.register(registration("ANALYZE", "OBJECT_REFINE").put("workerId", "other-worker"));
    }
    ApiException error = assertThrows(ApiException.class, () -> f.create(request()));
    assertEquals(503, error.status);
    assertEquals("OBJECT_REFINE_UNAVAILABLE", error.code);
    assertTrue(error.getMessage().contains("OBJECT_REFINE_HINTS"));
    assertEquals(0, f.jobCount());
  }

  @ParameterizedTest @ValueSource(strings = {"oldWorker", "wrongDecoder", "noDecoders", "missingDependency"})
  void incapableWorkersCannotLeaseQueuedV3(String scenario) {
    f.jobs.register(registration("ANALYZE", "OBJECT_REFINE", "OBJECT_REFINE_HINTS").put("workerId", "hint-worker"));
    String id = f.create(request()).path("jobId").asText();
    if (!"oldWorker".equals(scenario)) {
      ObjectNode worker = registration("ANALYZE", "OBJECT_REFINE", "OBJECT_REFINE_HINTS");
      if ("wrongDecoder".equals(scenario)) worker.putArray("decoders").add("RAW");
      if ("noDecoders".equals(scenario)) worker.putArray("decoders");
      f.jobs.register(worker);
      if ("missingDependency".equals(scenario)) {
        WorkerRegistry.Worker registered = f.jobs.workers.get("r15-worker");
        f.jobs.workers.put("r15-worker", new WorkerRegistry.Worker(Set.of("ANALYZE", "OBJECT_REFINE_HINTS"),
            registered.runtime(), registered.decoders(), Instant.now()));
      }
    }
    assertTrue(f.tree(f.jobs.claim(Json.obj().put("workerId", "r15-worker"))).isNull());
    assertEquals(0, Catalog.num(f.db.one("SELECT count(*) AS n FROM job_attempt WHERE job_id=?", id), "n"));
    assertEquals("QUEUED", f.tree(f.selection.get(f.photoId, id)).path("state").asText());
    JsonNode active = f.tree(f.jobs.claim(Json.obj().put("workerId", "hint-worker")));
    assertEquals(id, active.at("/job/id").asText());
    assertEquals(request(), active.at("/job/request"));
  }

  @Test void activeV3DeduplicationStillRequiresNewCapabilityAfterWorkerDowngrade() {
    f.jobs.register(registration("ANALYZE", "OBJECT_REFINE", "OBJECT_REFINE_HINTS"));
    String id = f.create(request()).path("jobId").asText();
    f.jobs.register(registration("ANALYZE", "OBJECT_REFINE"));
    assertEquals(503, assertThrows(ApiException.class, () -> f.create(request())).status);
    assertEquals(1, f.jobCount());
    assertEquals("QUEUED", f.tree(f.selection.get(f.photoId, id)).path("state").asText());
  }

  JsonNode tool(MockMvc mvc, String id) throws Exception {
    String response = mvc.perform(get("/api/v1/system/capabilities"))
        .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    for (JsonNode tool : Json.read(response).at("/data/tools"))
      if (id.equals(tool.path("toolId").asText())) return tool;
    fail("Missing capability: " + id);
    return null;
  }

  @Test void capabilitiesEndpointExposesHintsSeparatelyAndTracksLiveWorkerSupport() throws Exception {
    MockMvc mvc = MockMvcBuilders.standaloneSetup(new ApiController(f.fixture.catalog, f.jobs,
        new LocalSecurity("test-worker-token"), f.db, f.fixture.store)).setControllerAdvice(new Errors()).build();
    JsonNode unavailable = tool(mvc, "OBJECT_REFINE_HINTS");
    assertEquals("IMPLEMENTED", unavailable.path("implementationState").asText());
    assertEquals("NOT_CONFIGURED", unavailable.path("availability").asText());
    assertTrue(unavailable.path("supportedRecipeVersions").isEmpty());
    assertEquals(32, unavailable.at("/inputLimits/maxHints").asInt());
    assertEquals(.001, unavailable.at("/inputLimits/minRadius").asDouble());
    assertEquals(.05, unavailable.at("/inputLimits/maxRadius").asDouble());
    assertEquals("READY", tool(mvc, "OBJECT_REFINE").path("availability").asText());
    f.jobs.register(registration("ANALYZE", "OBJECT_REFINE", "OBJECT_REFINE_HINTS").put("workerId", "hint-worker"));
    assertTrue(f.jobs.supports("OBJECT_REFINE_HINTS", "PNG"));
    assertTrue(f.jobs.supports("OBJECT_REFINE_HINTS", "JPEG"));
    assertFalse(f.jobs.supports("OBJECT_REFINE_HINTS", "RAW"));
    assertEquals("READY", tool(mvc, "OBJECT_REFINE_HINTS").path("availability").asText());
    WorkerRegistry.Worker worker = f.jobs.workers.get("hint-worker");
    f.jobs.workers.put("hint-worker", new WorkerRegistry.Worker(worker.capabilities(), worker.runtime(), worker.decoders(), Instant.now().minusSeconds(60)));
    assertEquals("NOT_CONFIGURED", tool(mvc, "OBJECT_REFINE_HINTS").path("availability").asText());
    assertEquals("READY", tool(mvc, "OBJECT_REFINE").path("availability").asText());
  }
}

package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.file.Path;
import java.time.Instant;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** R42: a cancelled refinement must not absorb or cancel the user's replacement request. */
class R42ObjectSelectionCancellationTest {
  @TempDir Path temp;
  R15ObjectSelectionIntegrationTest fixture;

  @BeforeEach void setUp() throws Exception {
    // Reuse the real SQLite/source/worker fixture without inheriting its tests.
    fixture = new R15ObjectSelectionIntegrationTest();
    fixture.temp = temp;
    fixture.setUp();
  }

  @AfterEach void close() throws Exception {
    if (fixture != null) fixture.close();
  }

  JsonNode get(String jobId) {
    return fixture.tree(fixture.selection.get(fixture.photoId, jobId));
  }

  void assertRejected(String code, org.junit.jupiter.api.function.Executable action) {
    ApiException error = assertThrows(ApiException.class, action);
    assertEquals(409, error.status);
    assertEquals(code, error.code);
  }

  @ParameterizedTest
  @ValueSource(strings = {"ACKNOWLEDGED", "RETRYABLE_FAILURE", "LEASE_EXPIRED"})
  void cancelRequestedAllowsReplacementAndOldWorkerCannotAffectIt(String cancellation) {
    ObjectNode request = fixture.request();
    String oldId = fixture.create(request).path("jobId").asText();
    JsonNode oldAttempt = fixture.runningAttempt(oldId);
    ObjectNode oldCredentials = fixture.fixture.credentials(oldAttempt);
    ObjectNode oldCompletion = fixture.completion(oldAttempt);
    fixture.jobs.cancel(oldId);
    assertEquals("CANCEL_REQUESTED", get(oldId).path("state").asText());

    JsonNode replacement = fixture.create(request.deepCopy());
    String newId = replacement.path("jobId").asText();
    assertNotEquals(oldId, newId, "A cancellation request is irreversible; retry needs a new job");
    assertEquals("QUEUED", replacement.path("state").asText());
    fixture.assertCanonicalRequest(oldId, request);
    fixture.assertCanonicalRequest(newId, request);
    assertEquals(newId, fixture.create(request.deepCopy()).path("jobId").asText());
    assertEquals(2, fixture.jobCount());

    // A repeated cancel or a late result belongs only to the old job.
    fixture.jobs.cancel(oldId);
    assertRejected("CANCEL_REQUESTED", () -> fixture.jobs.complete(oldId, oldCompletion));
    assertEquals("QUEUED", get(newId).path("state").asText());
    assertTrue(get(newId).path("selection").isNull());
    assertTrue(fixture.tree(fixture.jobs.claim(Json.obj().put("workerId", "r15-worker"))).isNull());

    switch (cancellation) {
      case "ACKNOWLEDGED" -> fixture.jobs.cancelled(oldId, oldCredentials);
      case "RETRYABLE_FAILURE" -> fixture.jobs.fail(oldId, oldCredentials.deepCopy()
          .put("errorCode", "OBJECT_REFINE_FAILED").put("retryable", true));
      case "LEASE_EXPIRED" -> {
        fixture.db.execute("UPDATE job SET lease_until=? WHERE id=?",
            Instant.now().minusSeconds(1).toString(), oldId);
        fixture.jobs.recoverExpired();
      }
      default -> fail("Unknown cancellation: " + cancellation);
    }
    assertEquals("CANCELLED", get(oldId).path("state").asText());
    assertTrue(get(oldId).path("selection").isNull());
    assertEquals("CANCELLED", fixture.db.required(
        "SELECT state FROM job_attempt WHERE id=?", oldAttempt.path("attemptId").asText()).get("state"));
    assertEquals("QUEUED", get(newId).path("state").asText());

    JsonNode newAttempt = fixture.runningAttempt(newId);
    assertNotEquals(oldAttempt.path("attemptId"), newAttempt.path("attemptId"));
    assertNotEquals(oldAttempt.path("leaseToken"), newAttempt.path("leaseToken"));
    assertEquals(newId, fixture.create(request.deepCopy()).path("jobId").asText());
    fixture.jobs.cancel(oldId);
    assertRejected("STALE_ATTEMPT", () -> fixture.jobs.cancelled(oldId, oldCredentials));
    assertRejected("STALE_ATTEMPT", () -> fixture.jobs.complete(oldId, oldCompletion));
    assertRejected("STALE_ATTEMPT", () -> fixture.jobs.fail(oldId, oldCredentials.deepCopy()
        .put("errorCode", "OBJECT_REFINE_FAILED").put("retryable", true)));
    assertRejected("STALE_ATTEMPT", () -> fixture.jobs.cancelled(newId, oldCredentials));
    assertRejected("STALE_ATTEMPT", () -> fixture.jobs.complete(newId, oldCompletion));
    assertEquals("RUNNING", get(newId).path("state").asText());

    ObjectNode newCompletion = fixture.completion(newAttempt);
    ObjectNode result = (ObjectNode) newCompletion.at("/metrics/objectSelection");
    result.set("points", R15ObjectSelectionTest.points(.2, .2, .8, .2, .8, .8, .2, .8));
    result.put("areaRatio", .36);
    assertEquals("SUCCEEDED", fixture.tree(fixture.jobs.complete(newId, newCompletion)).path("state").asText());
    fixture.jobs.cancel(oldId);
    assertEquals("SUCCEEDED", get(newId).path("state").asText());
    assertEquals(result, get(newId).path("selection"));
    assertEquals("CANCELLED", get(oldId).path("state").asText());
    assertEquals(2, fixture.jobCount());
  }
}

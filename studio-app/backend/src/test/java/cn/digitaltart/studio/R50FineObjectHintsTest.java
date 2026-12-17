package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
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

class R50FineObjectHintsTest {
  @TempDir Path temp;
  R15ObjectSelectionIntegrationTest f;
  static final String FINE = "OBJECT_REFINE_FINE_HINTS";
  static ObjectNode fineRequest() { return request().put("analysisVersion", ObjectSelection.VERSION_V4); }
  @BeforeEach void setUp() throws Exception { f=new R15ObjectSelectionIntegrationTest(); f.temp=temp; f.setUp(); }
  @AfterEach void close() throws Exception { if(f!=null) f.close(); }
  void capable() { f.jobs.register(registration("ANALYZE","OBJECT_REFINE","OBJECT_REFINE_HINTS",FINE)); }

  @ParameterizedTest @ValueSource(strings={"ANALYZE","OBJECT_REFINE","OBJECT_REFINE_HINTS"})
  void registrationRequiresEveryDependency(String missing) {
    ObjectNode body=registration("ANALYZE","OBJECT_REFINE","OBJECT_REFINE_HINTS",FINE);
    var caps=body.putArray("capabilities");
    for(String cap: new String[]{"ANALYZE","OBJECT_REFINE","OBJECT_REFINE_HINTS",FINE}) if(!cap.equals(missing))caps.add(cap);
    ApiException ex=assertThrows(ApiException.class,()->f.jobs.register(body));
    assertEquals(400,ex.status); assertTrue(ex.getMessage().contains(FINE));
  }
  @ParameterizedTest @ValueSource(strings={"v3Only","stale","wrongDecoder","missingDependency"})
  void creationCannotUseOldOrBrokenWorker(String scenario) {
    capable();
    var worker=f.jobs.workers.get("r15-worker");
    if(scenario.equals("v3Only"))f.jobs.register(registration("ANALYZE","OBJECT_REFINE","OBJECT_REFINE_HINTS"));
    if(scenario.equals("stale"))f.jobs.workers.put("r15-worker",new WorkerRegistry.Worker(worker.capabilities(),worker.runtime(),worker.decoders(),Instant.now().minusSeconds(60)));
    if(scenario.equals("wrongDecoder")) {var body=registration("ANALYZE","OBJECT_REFINE","OBJECT_REFINE_HINTS",FINE);body.putArray("decoders").add("RAW");f.jobs.register(body);}
    if(scenario.equals("missingDependency"))f.jobs.workers.put("r15-worker",new WorkerRegistry.Worker(Set.of("ANALYZE","OBJECT_REFINE",FINE),worker.runtime(),worker.decoders(),Instant.now()));
    assertEquals("OBJECT_REFINE_UNAVAILABLE",assertThrows(ApiException.class,()->f.create(fineRequest())).code);
    assertEquals(0,f.jobCount()); assertFalse(f.jobs.supports(FINE,"PNG"));
  }
  @Test void legacyWorkerCannotLeaseV4AndVersionsNeverDeduplicate() {
    capable(); String id=f.create(fineRequest()).path("jobId").asText();
    assertEquals(id,f.create(fineRequest()).path("jobId").asText());
    String legacy=f.create(request()).path("jobId").asText();assertNotEquals(id,legacy);
    f.jobs.register(registration("ANALYZE","OBJECT_REFINE","OBJECT_REFINE_HINTS").put("workerId","legacy"));
    JsonNode task=f.tree(f.jobs.claim(Json.obj().put("workerId","legacy")));
    assertEquals(legacy,task.at("/job/id").asText());
    assertEquals("QUEUED",f.tree(f.selection.get(f.photoId,id)).path("state").asText());
    // The application runs one job at a time, regardless of worker capability.
    assertTrue(f.tree(f.jobs.claim(Json.obj().put("workerId","r15-worker"))).isNull());
    ObjectNode completed=f.completion(task);
    ObjectNode selection=(ObjectNode)completed.at("/metrics/objectSelection");
    selection.put("version",ObjectSelection.VERSION_V3).put("inputHintCount",2);
    selection.putArray("holes");
    assertEquals("SUCCEEDED",f.tree(f.jobs.complete(legacy,completed)).path("state").asText());
    assertTrue(f.tree(f.jobs.claim(Json.obj().put("workerId","legacy"))).isNull());
    assertEquals(id,f.tree(f.jobs.claim(Json.obj().put("workerId","r15-worker"))).at("/job/id").asText());
  }
  @ParameterizedTest @ValueSource(strings={"v3","wrongCount","missingCount","malformedHole"})
  void completionMustMatchV4Contract(String corruption) {
    capable();String id=f.create(fineRequest()).path("jobId").asText();var active=f.runningAttempt(id);
    ObjectNode body=f.completion(active);ObjectNode selection=(ObjectNode)body.at("/metrics/objectSelection");
    selection.put("version",ObjectSelection.VERSION_V4).put("inputHintCount",2);selection.putArray("holes");
    switch(corruption) {
      case "v3" -> selection.put("version",ObjectSelection.VERSION_V3);
      case "wrongCount" -> selection.put("inputHintCount",1);
      case "missingCount" -> selection.remove("inputHintCount");
      case "malformedHole" -> selection.putArray("holes").add(R15ObjectSelectionTest.points(.01,.01,.02,.01,.01,.02));
    }
    assertThrows(ApiException.class,()->f.jobs.complete(id,body));
    assertEquals("RUNNING",f.tree(f.selection.get(f.photoId,id)).path("state").asText());
  }
  @Test void v4RoundTripKeepsHintsInTaskAndSelectionOutOfPhotoHistory() {
    capable();var before=f.tree(f.fixture.catalog.row(f.photoId));
    String id=f.create(fineRequest()).path("jobId").asText();var active=f.runningAttempt(id);
    assertEquals(fineRequest(),active.at("/job/request"));
    ObjectNode body=f.completion(active);ObjectNode selection=(ObjectNode)body.at("/metrics/objectSelection");
    selection.put("version",ObjectSelection.VERSION_V4).put("inputHintCount",2);selection.putArray("holes");
    assertEquals("SUCCEEDED",f.tree(f.jobs.complete(id,body)).path("state").asText());
    assertEquals(selection,f.tree(f.selection.get(f.photoId,id)).path("selection"));
    assertEquals(before,f.tree(f.fixture.catalog.row(f.photoId)));
  }
  @ParameterizedTest @ValueSource(strings={"missingHints","extraField","unknownVersion"})
  void v4StillRejectsMalformedEnvelopes(String corruption) {
    var body=fineRequest();
    if(corruption.equals("missingHints"))body.remove("hints");
    if(corruption.equals("extraField"))body.put("autoSeed",true);
    if(corruption.equals("unknownVersion"))body.put("analysisVersion","grabcut-object-v99");
    assertThrows(ApiException.class,()->ObjectSelection.validateRequest(body));
  }
}

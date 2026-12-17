package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.file.*;
import java.util.List;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
class R33ImageBackgroundIntegrationTest {
  @TempDir Path temp;R9FaceProtectionIntegrationTest h;
  @BeforeEach void open() throws Exception {h=new R9FaceProtectionIntegrationTest();h.temp=temp;h.open();}
  @AfterEach void close(){if(h!=null)h.close();}
  Catalog catalog(){return h.http.context.getBean(Catalog.class);}
  String blob(JsonNode photo){return Catalog.s(catalog().row(photo.path("id").asText()),"original_blob_id");}
  ObjectNode edits(JsonNode photo,String blob){var r=(ObjectNode)photo.at("/currentRevision/recipe").deepCopy();r.putArray("localAdjustments").add(R3RecipeTest.brushLayer("mask"));r.set("background",R33ImageBackgroundTest.background(blob));return r;}
  @Test void projectSourcesClaimHashPersistenceAndMissingFile() throws Exception {
    var http=h.http;JsonNode photo=http.readyPhoto();String id=photo.path("id").asText(),blob=blob(photo),project=photo.path("projectId").asText();
    var sources=http.get("projects/"+project+"/background-sources").path("items");assertEquals(1,sources.size());assertEquals(blob,sources.get(0).path("blobId").asText());assertFalse(sources.get(0).path("thumbnailArtifactId").isNull());
    var r=edits(photo,blob);photo=http.save(photo,r).get("photo");
    JsonNode initial=photo;assertThrows(ApiException.class,()->h.createJobDirect(initial,"PREVIEW"));
    h.register("r33",List.of("PREVIEW","EXPORT","IMAGE_BACKGROUND"),"PNG");
    var draft=h.draft(photo,r,"EXACT");assertTrue(h.claim(R5ReshapeIntegrationTest.WORKER).isNull());
    var claim=h.claim("r33");assertEquals(draft.path("jobId"),claim.at("/job/id"));assertEquals(blob,claim.at("/backgroundInput/blobId").asText());assertEquals(catalog().row(id).get("sha256"),claim.at("/backgroundInput/sha256").asText());h.finishCancelled(claim);
    http.close();http.open();assertEquals(photo.at("/currentRevision/recipe"),http.get("photos/"+id).at("/currentRevision/recipe"));
    Files.delete(catalog().store.resolve(Catalog.s(catalog().row(id),"storage_key")));
    var ex=assertThrows(ApiException.class,()->catalog().normalize(r,catalog().row(id)));assertEquals("BACKGROUND_SOURCE_MISSING",ex.code);
  }
  @Test void crossProjectPendingAndWrongFormatRejected() throws Exception {
    var first=h.http.readyPhoto();var second=h.http.readyPhoto();var row=catalog().row(first.path("id").asText());
    var foreign=edits(first,blob(second));assertEquals("BACKGROUND_SOURCE_INVALID",assertThrows(ApiException.class,()->catalog().normalize(foreign,row)).code);
    var valid=edits(first,blob(first));catalog().db.execute("UPDATE photo_asset SET import_state='PENDING' WHERE id=?",first.path("id").asText());assertThrows(ApiException.class,()->catalog().normalize(valid,row));
    catalog().db.execute("UPDATE photo_asset SET import_state='READY' WHERE id=?",first.path("id").asText());
    catalog().db.execute("UPDATE file_blob SET mime_type='image/x-raw' WHERE id=?",blob(first));assertThrows(ApiException.class,()->catalog().normalize(valid,row));
  }
  @Test void missingQueuedBackgroundFailsAndDoesNotBlockOtherJobs() throws Exception {
    var photo=h.http.readyPhoto();h.register("r33",List.of("PREVIEW","EXPORT","IMAGE_BACKGROUND"),"PNG");var r=edits(photo,blob(photo));var ticket=h.draft(photo,r,"EXACT");
    var unrelated=h.formal(photo);
    catalog().db.execute("UPDATE file_blob SET mime_type='image/x-raw' WHERE id=?",blob(photo));
    // The missing resource is terminal, not an unclaimable queue head.
    var claim=h.claim("r33");assertEquals(unrelated.path("jobId"),claim.at("/job/id"));
    var failed=h.http.get("jobs/"+ticket.path("jobId").asText());assertEquals("FAILED",failed.path("state").asText());assertEquals("FAILED",failed.path("stage").asText());assertEquals("BACKGROUND_SOURCE_INVALID",failed.path("errorCode").asText());h.finishCancelled(claim);
  }
}

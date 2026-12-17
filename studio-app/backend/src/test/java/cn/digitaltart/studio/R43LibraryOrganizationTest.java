package cn.digitaltart.studio;

import static cn.digitaltart.studio.R43MigrationFixture.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.file.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.test.web.servlet.*;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class R43LibraryOrganizationTest {
  Path dir; Store store; Database db; Catalog catalog;
  @BeforeEach void setup() throws Exception {
    dir=scenario("library-"+Json.id());seed(dir); store=new Store(dir.toString()); db=new Database(store); catalog=new Catalog(db,store,new Recipe());
  }
  @AfterEach void close() throws Exception { if(db!=null) db.close(); }
  JsonNode tree(Object value) {return Json.M.valueToTree(value);}
  JsonNode album(String name) {return tree(catalog.library.createAlbum("project",Json.obj().put("name",name)));}
  JsonNode batch(String patch) {return Json.read("{\"targets\":[{\"photoId\":\"photo\",\"version\":0},{\"photoId\":\"other\",\"version\":0}],\"patch\":"+patch+"}");}
  @Test void metadataAndAlbumsSurviveReopenWithoutChangingRecipesOrResources() throws Exception {
    var before=capture(dir); var hashes=resources(dir); var a=album("秋日精选"); String id=a.path("id").asText();
    var result=tree(catalog.library.batch("project",batch("{\"flag\":\"PICK\",\"colorLabel\":\"BLUE\",\"addTags\":[\"外景\",\" 外景 \"],\"addAlbumIds\":[\""+id+"\"]}")));
    assertEquals(2,result.path("items").size()); assertEquals(1,result.at("/items/0/organization/tags").size());
    assertEquals(2,tree(catalog.library.albums("project")).at("/items/0/photoCount").asInt());
    assertEquals(2,tree(catalog.photos("project",Map.of("flag","PICK","colorLabel","BLUE","tag","外景","albumId",id))).path("items").size());
    assertEquals(0,tree(catalog.photos("project",Map.of("flag","REJECT"))).path("items").size());
    db.close(); db=new Database(store);catalog=new Catalog(db,store,new Recipe());
    assertEquals("PICK",catalog.organization("photo").get("flag"));
    assertEquals(List.of(id),catalog.organization("other").get("albumIds"));
    assertPreserved(dir,before,hashes,4);
    evidence("library-reopen",Map.of("status","passed","photoCount",2,"recipeAndResourcesUnchanged",true));
  }
  @Test void conflictAndInvalidSecondTargetNeverPartiallyApply() {
    catalog.organize("other",Json.obj().put("rating",3),"0");
    var ex=assertThrows(ApiException.class,()->catalog.library.batch("project",batch("{\"flag\":\"PICK\"}")));
    assertEquals(409,ex.status);assertEquals(0,catalog.organization("photo").get("version"));assertEquals("NONE",catalog.organization("photo").get("flag"));
    var body=batch("{\"addTags\":[\"临时\"],\"addAlbumIds\":[\"absent\"]}");
    ((com.fasterxml.jackson.databind.node.ObjectNode)body.at("/targets/1")).put("version",1);
    assertThrows(ApiException.class,()->catalog.library.batch("project",body));
    assertEquals(List.of(),catalog.organization("photo").get("tags"));assertEquals(0,catalog.organization("photo").get("version"));
  }
  @Test void additiveTagsPreserveDifferencesAndArchiveDoesNotDeletePhotos() {
    var a=album("Album");String id=a.path("id").asText();
    catalog.organize("photo",Json.read("{\"addTags\":[\"已有\"],\"addAlbumIds\":[\""+id+"\"]}"),"0");
    var b=batch("{\"addTags\":[\"共同\"]}");((com.fasterxml.jackson.databind.node.ObjectNode)b.at("/targets/0")).put("version",1);
    catalog.library.batch("project",b);
    assertEquals(2,((List<?>)catalog.organization("photo").get("tags")).size());assertEquals(List.of("共同"),catalog.organization("other").get("tags"));
    assertEquals(409,assertThrows(ApiException.class,()->album("album")).status);
    catalog.library.updateAlbum("project",id,Json.obj().put("name","Renamed"),"0");
    assertEquals(409,assertThrows(ApiException.class,()->catalog.library.updateAlbum("project",id,Json.obj().put("archived",true),"0")).status);
    catalog.library.updateAlbum("project",id,Json.obj().put("archived",true),"1");
    assertEquals(List.of(),catalog.organization("photo").get("albumIds"));assertEquals(3,catalog.organization("photo").get("version"));
    assertEquals(2,tree(catalog.photos("project",Map.of())).path("items").size());assertTrue(tree(catalog.library.albums("project")).path("items").isEmpty());
    album("Renamed");
  }
  @Test void crossProjectAndMalformedMetadataAreRejected() {
    var project=catalog.createProject(Json.obj().put("name","other"));
    var a=tree(catalog.library.createAlbum((String)project.get("id"),Json.obj().put("name","other")));
    assertThrows(ApiException.class,()->catalog.organize("photo",Json.read("{\"addAlbumIds\":[\""+a.path("id").asText()+"\"]}"),"0"));
    for(String patch:List.of("{}","{\"flag\":\"bad\"}","{\"rating\":6}","{\"addTags\":[\" \"]}","{\"addTags\":[2]}","{\"addTags\":[\"x\"],\"removeTags\":[\"x\"]}"))
      assertThrows(ApiException.class,()->catalog.organize("photo",Json.read(patch),"0"),patch);
    assertEquals(0,catalog.organization("photo").get("version"));
    assertThrows(ApiException.class,()->catalog.library.batch((String)project.get("id"),batch("{\"flag\":\"PICK\"}")));
  }
  @Test void cursorsRemainBoundToNewFilters() {
    catalog.library.batch("project",batch("{\"flag\":\"PICK\"}"));
    var first=tree(catalog.photos("project",Map.of("flag","PICK","limit","1")));
    String cursor=first.path("nextCursor").asText();assertFalse(cursor.isBlank());
    assertEquals(1,tree(catalog.photos("project",Map.of("flag","PICK","limit","1","cursor",cursor))).path("items").size());
    assertThrows(ApiException.class,()->catalog.photos("project",Map.of("flag","REJECT","cursor",cursor)));
  }
  @Test void routesEnforceNonceAndIfMatch() throws Exception {
    var security=new LocalSecurity("r43-library-token");var jobs=new Jobs(db,catalog,store,new Recipe());
    MockMvc mvc=MockMvcBuilders.standaloneSetup(new ApiController(catalog,jobs,security,db,store)).setControllerAdvice(new Errors()).addFilters(security).build();
    var bootstrap=mvc.perform(get("/api/v1/system/bootstrap").header("Host","127.0.0.1:8080")).andExpect(status().isOk()).andReturn();
    String nonce=Json.read(bootstrap.getResponse().getContentAsString()).at("/data/nonce").asText();
    mvc.perform(post("/api/v1/projects/project/albums").header("Host","127.0.0.1:8080").contentType("application/json").content("{\"name\":\"HTTP\"}")).andExpect(status().isForbidden());
    var result=mvc.perform(post("/api/v1/projects/project/albums").header("Host","127.0.0.1:8080").header("X-Studio-Nonce",nonce).contentType("application/json").content("{\"name\":\"HTTP\"}")).andExpect(status().isCreated()).andReturn();
    String id=Json.read(result.getResponse().getContentAsString()).at("/data/id").asText();
    mvc.perform(patch("/api/v1/projects/project/albums/"+id).header("Host","127.0.0.1:8080").header("X-Studio-Nonce",nonce).contentType("application/json").content("{\"name\":\"HTTP2\"}")).andExpect(status().is(428));
    mvc.perform(post("/api/v1/projects/project/organization-batches").header("Host","127.0.0.1:8080").header("X-Studio-Nonce",nonce).contentType("application/json").content(Json.str(batch("{\"flag\":\"PICK\"}")))).andExpect(status().isOk());
  }
}


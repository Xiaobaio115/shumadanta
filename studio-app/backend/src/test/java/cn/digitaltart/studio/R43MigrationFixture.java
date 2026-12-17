package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.sql.*;
import java.util.*;
import javax.imageio.ImageIO;
import org.springframework.core.io.ClassPathResource;

/** A genuine v1 schema, with two photos, a fork, a frozen export and real local resource bytes. */
final class R43MigrationFixture {
  static final String V2 = "002_recipe_v2_and_organization.sql", V3 = "003_local_culling.sql";
  static final List<String> TABLES = List.of("project", "file_blob", "photo_asset", "edit_revision",
      "model_registry", "mask_asset", "edit_revision_mask", "photo_analysis", "job", "job_attempt",
      "job_model", "artifact", "selection_group", "selection_member", "export_batch", "export_item");
  static final String LEGACY = "{  \"schemaVersion\":1, \"legacyUnknown\":[1,2],"
      + "\"background\":{\"foregroundMaskId\":\"mask\",\"backgroundBlobId\":\"background\"},"
      + "\"modelManifest\":[{\"modelId\":\"model\"}] }";

  static Path run() {
    Path p = Path.of(Objects.requireNonNull(System.getProperty("r43.runDir"), "Use verify-r43-reliability.mjs"))
        .toAbsolutePath().normalize();
    assertTrue(p.getFileName().toString().startsWith("r43-reliability-"));
    assertEquals(".run", p.getParent().getFileName().toString());
    return p;
  }
  static Path scenario(String name) throws IOException {
    Path p = run().resolve("scenarios/" + name); Files.createDirectories(p); return p;
  }
  static void evidence(String name, Object value) throws IOException {
    Path p = run().resolve("evidence/" + name + ".json"); Files.createDirectories(p.getParent());
    Files.writeString(p, Json.M.writerWithDefaultPrettyPrinter().writeValueAsString(value));
  }
  static String sql(String name) throws IOException {
    try (var in = new ClassPathResource("db/migrations/" + name).getInputStream()) {
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }
  }
  static Connection connect(Path directory) throws SQLException {
    return DriverManager.getConnection("jdbc:sqlite:" + directory.resolve("app.db"));
  }
  static void exec(Connection c, String sql, Object... args) throws SQLException {
    try (var s = c.prepareStatement(sql)) {
      for (int i=0;i<args.length;i++) s.setObject(i+1,args[i]); s.execute();
    }
  }
  static List<Map<String,Object>> rows(Connection c, String sql) throws SQLException {
    try (var s=c.createStatement(); var r=s.executeQuery(sql)) {
      List<Map<String,Object>> out=new ArrayList<>(); var meta=r.getMetaData();
      while(r.next()) { Map<String,Object> row=new LinkedHashMap<>();
        for(int i=1;i<=meta.getColumnCount();i++) row.put(meta.getColumnName(i),r.getObject(i)); out.add(row); }
      return out;
    }
  }
  static Map<String,Object> snapshot(Connection c) throws SQLException {
    Map<String,Object> out=new LinkedHashMap<>();
    for(String table:TABLES) out.put(table,rows(c,"SELECT * FROM "+table+" ORDER BY rowid"));
    return out;
  }
  static List<Map<String,Object>> ddl(Connection c) throws SQLException {
    return rows(c,"SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name");
  }
  static int version(Connection c) throws SQLException {
    return ((Number) rows(c,"SELECT MAX(version) AS v FROM schema_version").get(0).get("v")).intValue();
  }
  static void healthy(Connection c) throws SQLException {
    assertTrue(rows(c,"PRAGMA foreign_key_check").isEmpty());
    assertEquals("ok", rows(c,"PRAGMA integrity_check").get(0).values().iterator().next());
  }
  static void seed(Path dir) throws Exception {
    Files.createDirectories(dir);
    try(Connection c=connect(dir)) {
      try(var s=c.createStatement()) { s.executeUpdate(sql("001_init.sql")); }
      assertEquals(1,version(c));
      assertTrue(ddl(c).stream().anyMatch(r -> Objects.toString(r.get("sql"), "").contains("CHECK(recipe_version=1)")));
      assertTrue(rows(c,"SELECT name FROM sqlite_master WHERE name IN ('photo_organization','culling_run')").isEmpty());
      exec(c,"PRAGMA foreign_keys=ON"); c.setAutoCommit(false);
      exec(c,"INSERT INTO project VALUES('project','R43 v1 fork','2020-01-01',NULL)");
      Store store=new Store(dir.toString());
      for(String id:List.of("original","second","mask-blob","background","export-blob")) {
        String kind=switch(id) {case "mask-blob"->"MASK";case "background"->"BACKGROUND";case "export-blob"->"EXPORT";default->"ORIGINAL";};
        String key="resources/"+id+".png"; store.prepare(key);
        BufferedImage image=new BufferedImage(8,8,BufferedImage.TYPE_INT_ARGB);
        for(int y=0;y<8;y++) for(int x=0;x<8;x++) image.setRGB(x,y,0xff000000 | (id.hashCode()+x*43+y*17)&0xffffff);
        ImageIO.write(image,"png",store.resolve(key).toFile());
        exec(c,"INSERT INTO file_blob VALUES(?,?,?,?,?,'image/png',8,8,'READY','2020-01-01')",
          id,key,store.hash(store.resolve(key)),Files.size(store.resolve(key)),kind);
      }
      store.prepare("resources/model.bin");Files.writeString(store.resolve("resources/model.bin"),"R43 synthetic legacy model bytes; never executed");
      exec(c,"INSERT INTO model_registry VALUES('model','legacy','1',?,'resources/model.bin','local-fixture','test','test','synthetic','none','APPROVED','2020-01-01','2020-01-01')",store.hash(store.resolve("resources/model.bin")));
      for(String p:List.of("photo","other")) {
        exec(c,"INSERT INTO photo_asset(id,project_id,original_blob_id,display_name,import_state,current_revision_id,version,created_at) VALUES(?,'project',?,?,'READY',NULL,9,'2020-01-01')",p,p.equals("photo")?"original":"second",p+".png");
      }
      String[][] history={{"r0","photo",null},{"r1","photo","r0"},{"r2","photo","r0"},{"r3","photo","r1"},{"q0","other",null}};
      for(int i=0;i<history.length;i++) {
        String recipe=i==0?"{}":LEGACY;
        exec(c,"INSERT INTO edit_revision VALUES(?,?,?,?,1,?,?,?,'2020-01-01')",history[i][0],history[i][1],history[i][2],i==4?0:i,recipe,Json.hash(recipe),"legacy "+history[i][0]);
      }
      exec(c,"UPDATE photo_asset SET current_revision_id=CASE id WHEN 'photo' THEN 'r2' ELSE 'q0' END");
      exec(c,"INSERT INTO mask_asset VALUES('mask','photo','mask-blob','r0','ORIENTED_SOURCE',8,8,'legacy-model','model','2020-01-01')");
      exec(c,"INSERT INTO edit_revision_mask VALUES('photo','r1','mask')");
      exec(c,"INSERT INTO edit_revision_mask VALUES('photo','r2','mask')");
      exec(c,"INSERT INTO photo_analysis VALUES('analysis','photo',?,'legacy-v1','[]','{}','2020-01-01')","a".repeat(64));
      exec(c,"INSERT INTO job(id,project_id,photo_id,revision_id,type,state,request_json,idempotency_key,created_at,updated_at) VALUES('export-job','project','photo','r1','EXPORT','QUEUED','{}','old-export','2020-01-01','2020-01-01')");
      exec(c,"INSERT INTO job_attempt(id,job_id,attempt_no,lease_token,worker_id,state,started_at,heartbeat_at,finished_at) VALUES('attempt','export-job',1,'legacy-lease','legacy-worker','SUCCEEDED','2020-01-01','2020-01-01','2020-01-01')");
      exec(c,"UPDATE job SET state='SUCCEEDED',progress=1,active_attempt_id='attempt' WHERE id='export-job'");
      exec(c,"INSERT INTO job_model VALUES('export-job','model')");
      exec(c,"INSERT INTO artifact VALUES('artifact','export-job','attempt','export-blob','EXPORT','legacy-v1','2020-01-01')");
      exec(c,"INSERT INTO selection_group VALUES('group','project','legacy-run','SIMILAR','2020-01-01')");
      exec(c,"INSERT INTO selection_member VALUES('group','photo',1,90,'KEEP','[]')");
      exec(c,"INSERT INTO selection_member VALUES('group','other',2,70,'SKIP','[]')");
      exec(c,"INSERT INTO export_batch VALUES('batch','project','{}','legacy-batch','2020-01-01')");
      exec(c,"INSERT INTO export_item VALUES('item','batch','photo','r1','export-job','legacy.png')");
      c.commit(); healthy(c);
    }
  }
  static Map<String,String> resources(Path dir) throws IOException {
    Store store=new Store(dir.toString());Map<String,String> out=new TreeMap<>();
    try(var files=Files.walk(dir.resolve("resources"))) {
      for(Path p:files.filter(Files::isRegularFile).toList()) out.put(dir.relativize(p).toString().replace('\\','/'),store.hash(p));
    }
    return out;
  }
  static Path backup(Path dir,int beforeVersion) throws IOException {
    try(var files=Files.list(dir.resolve("backups"))) {
      var matches=files.filter(p -> p.getFileName().toString().startsWith("pre-v"+(beforeVersion+1)+"-")).toList();
      assertEquals(1,matches.size());return matches.get(0);
    }
  }
  static void verifyBackup(Path file,int version,Map<String,Object> expected) throws Exception {
    try(Connection c=DriverManager.getConnection("jdbc:sqlite:file:"+file.toUri().getRawPath()+"?mode=ro")) {
      assertEquals(version,version(c));assertEquals(expected,snapshot(c));healthy(c);
    }
  }
  static void assertPreserved(Path dir,Map<String,Object> before,Map<String,String> hashes,int expectedVersion) throws Exception {
    try(Connection c=connect(dir)) { assertEquals(expectedVersion,version(c));assertEquals(before,snapshot(c));healthy(c); }
    assertEquals(hashes,resources(dir));
  }
  static Map<String,Object> capture(Path dir) throws SQLException { try(Connection c=connect(dir)){return snapshot(c);} }
  static void restore(Path backup,Path original,Path destination) throws IOException {
    Files.createDirectories(destination);Files.copy(backup,destination.resolve("app.db"));
    try(var files=Files.walk(original.resolve("resources"))) {
      for(Path p:files.toList()) {Path q=destination.resolve(original.relativize(p));
        if(Files.isDirectory(p))Files.createDirectories(q);else Files.copy(p,q);}
    }
  }
}

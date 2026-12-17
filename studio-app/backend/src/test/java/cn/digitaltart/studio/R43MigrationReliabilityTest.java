package cn.digitaltart.studio;

import static cn.digitaltart.studio.R43MigrationFixture.*;
import static org.junit.jupiter.api.Assertions.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.sql.*;
import java.util.*;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class R43MigrationReliabilityTest {
  @Test void genuineV1WalBackupPreservesBranchesResourcesAndConstraints() throws Exception {
    Path dir=scenario("normal-v1");seed(dir);
    Map<String,String> hashes=resources(dir);
    try(Connection writer=connect(dir)) {
      exec(writer,"PRAGMA wal_autocheckpoint=0");
      exec(writer,"UPDATE project SET name='committed v1 WAL fork' WHERE id='project'");
      assertTrue(Files.size(dir.resolve("app.db-wal"))>0);
      var before=snapshot(writer);evidence("v1-before",Map.of("version",version(writer),"ddl",ddl(writer),"tables",before,"resources",hashes));
      List<String> observed=new ArrayList<>();
      R43MigrationProbe.OBSERVER.set((db,sql) -> {
        if(sql.equals("DROP TABLE edit_revision;") || sql.startsWith("CREATE TABLE culling_run (")) {
          try {int previous=sql.startsWith("DROP")?1:2;verifyBackup(backup(dir,previous),previous,before);observed.add(sql);}
          catch(Exception e){throw new IllegalStateException(e);}
        }
      });
      try(Database db=new R43MigrationProbe.ObservedDatabase(new Store(dir.toString()))) {
        assertEquals(2,observed.size());assertEquals(1,((Number)db.one("PRAGMA foreign_keys").values().iterator().next()).intValue());
        assertEquals(2,db.query("SELECT * FROM photo_organization WHERE favorite=0 AND rating=0 AND version=0").size());
        assertTrue(db.query("SELECT * FROM culling_run").isEmpty());
        assertPreserved(dir,before,hashes,4);
        assertThrows(IllegalStateException.class,()->db.execute("UPDATE edit_revision SET label='bad' WHERE id='r0'"));
        assertThrows(IllegalStateException.class,()->db.execute("DELETE FROM edit_revision WHERE id='r0'"));
        assertThrows(IllegalStateException.class,()->db.execute("INSERT INTO edit_revision VALUES('bad','photo','q0',4,2,'{\"schemaVersion\":2}',?,'bad','now')","f".repeat(64)));
        assertThrows(IllegalStateException.class,()->db.execute("INSERT INTO edit_revision VALUES('bad','photo','r2',4,2,'{}',?,'bad','now')","f".repeat(64)));
        assertThrows(IllegalStateException.class,()->db.tx(()->{db.execute("UPDATE photo_asset SET current_revision_id='q0' WHERE id='photo'");return null;}));
        // A legal new v2 revision is accepted, then intentionally rolled back so old rows remain comparable.
        assertThrows(IllegalArgumentException.class,()->db.tx(()->{
          db.execute("INSERT INTO edit_revision VALUES('new','photo','r2',4,2,'{\"schemaVersion\":2}',?,'new','now')","f".repeat(64));
          assertNotNull(db.one("SELECT * FROM edit_revision WHERE id='new'"));throw new IllegalArgumentException("test rollback");}));
        db.validate();
      } finally {R43MigrationProbe.OBSERVER.remove();}
      verifyBackup(backup(dir,1),1,before);verifyBackup(backup(dir,2),2,before);verifyBackup(backup(dir,3),3,before);
      long backupCount;try(var files=Files.list(dir.resolve("backups"))){backupCount=files.count();}
      try(Database db=new Database(new Store(dir.toString()))){db.validate();}
      try(var files=Files.list(dir.resolve("backups"))){assertEquals(backupCount,files.count());}
      assertPreserved(dir,before,hashes,4);
      evidence("normal-v1-result",Map.of("status","passed","fromVersion",1,"toVersion",4,"oldTablesUnchanged",before,
        "resources",hashes,"backupsObservedBeforeCommit",observed,"v4ReopenWasOnlyIdempotenceCheck",true));
    }
  }

  @ParameterizedTest @ValueSource(strings={"v2-bad-sql","v2-invalid-fk","v3-bad-sql","v4-bad-sql"})
  void badMigrationRollsBackDDLVersionAndRowsThenRetries(String mode) throws Exception {
    Path dir=scenario(mode);seed(dir);var before=capture(dir);var hashes=resources(dir);
    List<Map<String,Object>> originalDDL;try(Connection c=connect(dir)){originalDDL=ddl(c);}
    String file=mode.startsWith("v2")?V2:mode.startsWith("v4")?"004_library_organization.sql":V3, original=sql(file);
    String broken=mode.equals("v2-bad-sql")?original.replace("DROP TABLE edit_revision;","DROP TABLE edit_revision;\nINSERT INTO r43_missing_table VALUES(1);")
      :mode.equals("v2-invalid-fk")?original+"\nUPDATE photo_asset SET current_revision_id='absent' WHERE id='photo';\n"
      :original+"\nINSERT INTO r43_missing_table VALUES(1);\n";
    Path override=dir.resolve("injected-"+file);Files.writeString(override,broken);
    ClassLoader previous=Thread.currentThread().getContextClassLoader();
    ClassLoader faultLoader=new ClassLoader(previous) {
      @Override public InputStream getResourceAsStream(String name) {
        if(name.equals("db/migrations/"+file))return new ByteArrayInputStream(broken.getBytes(StandardCharsets.UTF_8));
        return super.getResourceAsStream(name);
      }
    };
    String failure;
    try {
      Thread.currentThread().setContextClassLoader(faultLoader);
      failure=assertThrows(IllegalStateException.class,()->new Database(new Store(dir.toString()))).toString();
    } finally {Thread.currentThread().setContextClassLoader(previous);}
    int rolledBackVersion=mode.startsWith("v2")?1:mode.startsWith("v4")?3:2;
    assertPreserved(dir,before,hashes,rolledBackVersion);verifyBackup(backup(dir,1),1,before);
    try(Connection c=connect(dir)) {
      if(rolledBackVersion==1)assertEquals(originalDDL,ddl(c));
      else if(rolledBackVersion==2) {assertTrue(rows(c,"SELECT name FROM sqlite_master WHERE name LIKE 'culling_%' OR name IN ('ix_job_photo_project_pair','ix_analysis_photo_pair')").isEmpty());verifyBackup(backup(dir,2),2,before);}
      else {assertTrue(rows(c,"SELECT name FROM sqlite_master WHERE name IN ('library_album','photo_tag','album_photo')").isEmpty());assertFalse(rows(c,"PRAGMA table_info(photo_organization)").stream().anyMatch(r->r.get("name").equals("flag")));verifyBackup(backup(dir,3),3,before);}
    }
    // Restore a verified v1 backup into another isolated project, including its resources.
    Path recovered=dir.resolve("restored-project");restore(backup(dir,1),dir,recovered);
    try(Database db=new Database(new Store(recovered.toString()))){db.validate();}
    assertPreserved(recovered,before,hashes,4);
    // Retry the failed directory too: constructor failure must release its process lock.
    try(Database db=new Database(new Store(dir.toString()))){db.validate();}
    assertPreserved(dir,before,hashes,4);
    evidence(mode,Map.of("status","passed","fault",mode,"failure",failure,"rolledBackToVersion",rolledBackVersion,
      "rollbackBoundary","retained committed schema "+rolledBackVersion,
      "restoredFromV1Backup",true,"retrySucceeded",true,"resourceHashes",hashes,"injectedSqlSha256",new Store(dir.toString()).hash(override)));
  }

  @ParameterizedTest @ValueSource(strings={"v2-drop","v3-before-commit","v4-before-commit"})
  void abruptProcessExitRecoversTheLastCommittedSchemaAndBackup(String boundary) throws Exception {
    Path dir=scenario("crash-"+boundary);seed(dir);var before=capture(dir);var hashes=resources(dir);
    List<Map<String,Object>> originalDDL;try(Connection c=connect(dir)){originalDDL=ddl(c);}
    Path marker=dir.resolve("crash-marker.json"), log=dir.resolve("child.log");
    String cp=System.getProperty("surefire.test.class.path",System.getProperty("java.class.path"));
    List<String> command=List.of(Path.of(System.getProperty("java.home"),"bin","java.exe").toString(),
      "-Djava.io.tmpdir="+System.getProperty("java.io.tmpdir"),"-Djava.awt.headless=true","-cp",cp,
      R43MigrationProbe.class.getName(),dir.toString(),marker.toString(),boundary);
    Process child=new ProcessBuilder(command).directory(dir.toFile()).redirectErrorStream(true).redirectOutput(log.toFile()).start();
    try {
      assertTrue(child.waitFor(40,TimeUnit.SECONDS),"Migration child timed out: "+log);
      assertEquals(73,child.exitValue(),Files.readString(log));
    } finally {if(child.isAlive()){child.destroyForcibly();assertTrue(child.waitFor(10,TimeUnit.SECONDS));}}
    assertTrue(Files.exists(marker));var crash=Json.M.readTree(Files.readString(marker));
    assertEquals(boundary,crash.path("boundary").asText());
    if(boundary.equals("v2-drop"))assertFalse(crash.path("uncommittedTables").toString().contains("\"edit_revision\""));
    else assertEquals(boundary.startsWith("v4")?4:3,crash.path("uncommittedSchemaVersion").asInt());
    int committed=boundary.equals("v2-drop")?1:boundary.startsWith("v4")?3:2;
    assertPreserved(dir,before,hashes,committed);verifyBackup(backup(dir,1),1,before);
    try(Connection c=connect(dir)) {
      if(committed==1)assertEquals(originalDDL,ddl(c));
      else if(committed==2) {assertTrue(rows(c,"SELECT name FROM sqlite_master WHERE name LIKE 'culling_%'").isEmpty());verifyBackup(backup(dir,2),2,before);}
      else {assertTrue(rows(c,"SELECT name FROM sqlite_master WHERE name IN ('library_album','photo_tag','album_photo')").isEmpty());verifyBackup(backup(dir,3),3,before);}
    }
    try(Database db=new Database(new Store(dir.toString()))){db.validate();}
    assertPreserved(dir,before,hashes,4);
    evidence("crash-"+boundary,Map.of("status","passed","termination","Runtime.halt(73), no cleanup",
      "marker",crash,"recoveredVersionBeforeRetry",committed,"retryVersion",4,"resources",hashes));
  }
}

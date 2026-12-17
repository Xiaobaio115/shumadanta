package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.sql.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.core.io.ClassPathResource;

class MigrationIntegrationTest {
  @TempDir Path temp;
  static final String LEGACY_JSON = "{  \"schemaVersion\":1,\"unknownV1Field\": [1,2] }";

  void oldDatabase(boolean corrupt) throws Exception {
    try (Connection c = DriverManager.getConnection("jdbc:sqlite:" + temp.resolve("app.db"))) {
      String sql;
      try (var in = new ClassPathResource("db/migrations/001_init.sql").getInputStream()) {
        sql = new String(in.readAllBytes(), StandardCharsets.UTF_8);
      }
      try (Statement s = c.createStatement()) {
        s.executeUpdate(sql);
      }
      try (Statement s = c.createStatement()) {
        s.execute("PRAGMA foreign_keys=OFF");
        s.execute("INSERT INTO project VALUES('project','legacy','2020-01-01',NULL)");
        s.execute(
            "INSERT INTO file_blob(id,storage_key,sha256,byte_size,kind,mime_type,state,created_at)"
                + " VALUES('blob','originals/legacy.png','"
                + "a".repeat(64)
                + "',10,'ORIGINAL','image/png','READY','2020-01-01')");
        s.execute(
            "INSERT INTO"
                + " photo_asset(id,project_id,original_blob_id,display_name,import_state,current_revision_id,version,created_at)"
                + " VALUES('photo','project','blob','legacy.png','READY','r1',9,'2020-01-01')");
      }
      try (PreparedStatement p =
          c.prepareStatement("INSERT INTO edit_revision VALUES(?,?,?,?,1,?,?,?,?)")) {
        for (int i = 0; i < 2; i++) {
          p.setString(1, "r" + i);
          p.setString(2, "photo");
          p.setString(3, i == 0 ? null : corrupt ? "absent" : "r0");
          p.setInt(4, i);
          p.setString(5, i == 0 ? "{}" : LEGACY_JSON);
          p.setString(6, String.valueOf(i).repeat(64));
          p.setString(7, "legacy " + i);
          p.setString(8, "2020-01-01");
          p.executeUpdate();
        }
      }
    }
  }

  @Test
  void preservesLegacyRowsBacksUpAndReinstatesAllConstraints() throws Exception {
    oldDatabase(false);
    Store store = new Store(temp.toString());
    try (Database db = new Database(store)) {
      assertEquals(
          4, ((Number) db.one("SELECT max(version) AS v FROM schema_version").get("v")).intValue());
      assertEquals(
          "{}", db.one("SELECT recipe_json FROM edit_revision WHERE id='r0'").get("recipe_json"));
      var row = db.one("SELECT * FROM edit_revision WHERE id='r1'");
      assertEquals(LEGACY_JSON, row.get("recipe_json"));
      assertEquals("1".repeat(64), row.get("recipe_hash"));
      assertEquals("r0", row.get("parent_id"));
      assertEquals(
          "r1", db.one("SELECT current_revision_id FROM photo_asset").get("current_revision_id"));
      assertEquals(
          9, ((Number) db.one("SELECT version FROM photo_asset").get("version")).intValue());
      assertEquals(
          0, ((Number) db.one("SELECT version FROM photo_organization").get("version")).intValue());
      assertThrows(
          IllegalStateException.class,
          () -> db.execute("UPDATE edit_revision SET label='changed' WHERE id='r0'"));
      assertThrows(
          IllegalStateException.class, () -> db.execute("DELETE FROM edit_revision WHERE id='r0'"));
      assertThrows(
          IllegalStateException.class,
          () ->
              db.execute(
                  "INSERT INTO edit_revision"
                      + " VALUES('invalid','photo',NULL,2,2,'{}',?,'invalid','now')",
                  "0".repeat(64)));
      assertThrows(
          IllegalStateException.class,
          () ->
              db.execute(
                  "INSERT INTO edit_revision"
                      + " VALUES('invalid','photo','absent',2,2,'{\"schemaVersion\":2}',?,'invalid','now')",
                  "0".repeat(64)));
      db.execute(
          "INSERT INTO edit_revision"
              + " VALUES('new','photo','r1',2,2,'{\"schemaVersion\":2}',?,'new','now')",
          "2".repeat(64));
      db.execute("INSERT INTO project VALUES('p2','second','now',NULL)");
      db.execute("INSERT INTO import_group VALUES('group','p2','g','unique','hash','{}','now')");
      assertThrows(
          IllegalStateException.class,
          () -> db.execute("INSERT INTO photo_import_source VALUES('photo','project','group','')"));
      db.validate();
    }
    try (var backups = Files.list(temp.resolve("backups"))) {
      var paths = backups.toList();
      assertEquals(3, paths.size());
      Path v1Backup = paths.stream().filter(p -> p.getFileName().toString().startsWith("pre-v2-")).findFirst().orElseThrow();
      assertTrue(paths.stream().anyMatch(p -> p.getFileName().toString().startsWith("pre-v3-")));
      try (Connection backup = DriverManager.getConnection("jdbc:sqlite:" + v1Backup);
          Statement s = backup.createStatement()) {
        try (ResultSet r = s.executeQuery("SELECT max(version) FROM schema_version")) {
          assertTrue(r.next());
          assertEquals(1, r.getInt(1));
        }
        try (ResultSet r = s.executeQuery("SELECT recipe_json FROM edit_revision WHERE id='r1'")) {
          assertTrue(r.next());
          assertEquals(LEGACY_JSON, r.getString(1));
        }
      }
    }
    try (Database reopened = new Database(store)) {
      reopened.validate();
    }
  }

  @Test
  void failedUpgradeRollsBackAndReleasesProcessLock() throws Exception {
    oldDatabase(true);
    Store store = new Store(temp.toString());
    assertThrows(IllegalStateException.class, () -> new Database(store));
    try (Connection c = DriverManager.getConnection("jdbc:sqlite:" + temp.resolve("app.db"));
        Statement s = c.createStatement()) {
      try (ResultSet r = s.executeQuery("SELECT max(version) FROM schema_version")) {
        assertTrue(r.next());
        assertEquals(1, r.getInt(1));
      }
      try (ResultSet r =
          s.executeQuery(
              "SELECT count(*) FROM sqlite_master WHERE name IN"
                  + " ('photo_organization','edit_revision_new')")) {
        assertTrue(r.next());
        assertEquals(0, r.getInt(1));
      }
      try (ResultSet r =
          s.executeQuery(
              "SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name LIKE"
                  + " 'revision_no_%'")) {
        assertTrue(r.next());
        assertEquals(2, r.getInt(1));
      }
      // Repair the intentionally corrupt fixture without changing immutable existing rows.
      s.execute(
          "INSERT INTO edit_revision VALUES('absent','photo',NULL,2,1,'{}','"
              + "f".repeat(64)
              + "','repair','now')");
    }
    try (Database recovered = new Database(store)) {
      recovered.validate();
    }
  }

  void v2Database() throws Exception {
    oldDatabase(false);
    try (Connection c = DriverManager.getConnection("jdbc:sqlite:" + temp.resolve("app.db"));
        Statement s = c.createStatement();
        var in = new ClassPathResource("db/migrations/002_recipe_v2_and_organization.sql").getInputStream()) {
      s.execute("PRAGMA foreign_keys=OFF");
      s.executeUpdate(new String(in.readAllBytes(), StandardCharsets.UTF_8));
      s.execute("UPDATE photo_organization SET favorite=1,rating=5,version=7 WHERE photo_id='photo'");
      s.execute("INSERT INTO photo_analysis VALUES('old-analysis','photo','" + "b".repeat(64) + "','old-v1','[]','{}','now')");
      s.execute("INSERT INTO selection_group VALUES('old-group','project','old-run','EXACT','now')");
      s.execute("INSERT INTO selection_member VALUES('old-group','photo',1,80,'KEEP','[]')");
      s.execute("INSERT INTO job(id,project_id,photo_id,revision_id,type,state,request_json,idempotency_key,created_at,updated_at) VALUES('export-job','project','photo','r1','EXPORT','FAILED','{}','export-key','now','now')");
      s.execute("INSERT INTO export_batch VALUES('batch','project','{}','batch-key','now')");
      s.execute("INSERT INTO export_item VALUES('export-item','batch','photo','r1','export-job','legacy.png')");
    }
  }

  @Test void v2UpgradePreservesOrganizationAnalysisSelectionAndExportHistory() throws Exception {
    v2Database();
    try (Database db = new Database(new Store(temp.toString()))) {
      assertEquals(4, Catalog.num(db.one("SELECT max(version) AS v FROM schema_version"), "v"));
      assertEquals(LEGACY_JSON, db.one("SELECT recipe_json FROM edit_revision WHERE id='r1'").get("recipe_json"));
      assertEquals(5, Catalog.num(db.one("SELECT rating FROM photo_organization"), "rating"));
      assertEquals(7, Catalog.num(db.one("SELECT version FROM photo_organization"), "version"));
      assertEquals("KEEP", db.one("SELECT decision FROM selection_member").get("decision"));
      assertEquals("old-v1", db.one("SELECT analysis_version FROM photo_analysis").get("analysis_version"));
      assertEquals("legacy.png", db.one("SELECT output_name FROM export_item").get("output_name"));
      assertEquals("FAILED", db.one("SELECT state FROM job").get("state"));
      assertEquals(0, Catalog.num(db.one("SELECT count(*) AS n FROM culling_run"), "n"));
      db.validate();
    }
    try (var backups = Files.list(temp.resolve("backups"))) {
      var paths = backups.toList(); assertEquals(2, paths.size());
      try (Connection c = DriverManager.getConnection("jdbc:sqlite:"+paths.stream().filter(p -> p.getFileName().toString().startsWith("pre-v3-")).findFirst().orElseThrow()); Statement s = c.createStatement();
          ResultSet version = s.executeQuery("SELECT max(version) FROM schema_version")) {
        assertTrue(version.next()); assertEquals(2, version.getInt(1));
      }
    }
  }

  @Test void failedV3UpgradeRollsBackAndRetainsV2BackupAndHistory() throws Exception {
    v2Database();
    try (Connection c = DriverManager.getConnection("jdbc:sqlite:"+temp.resolve("app.db")); Statement s = c.createStatement()) {
      s.execute("CREATE TABLE culling_run(block_upgrade TEXT)");
    }
    assertThrows(IllegalStateException.class, () -> new Database(new Store(temp.toString())));
    try (Connection c = DriverManager.getConnection("jdbc:sqlite:"+temp.resolve("app.db")); Statement s = c.createStatement()) {
      try (ResultSet r = s.executeQuery("SELECT max(version) FROM schema_version")) { assertTrue(r.next()); assertEquals(2,r.getInt(1)); }
      try (ResultSet r = s.executeQuery("SELECT count(*) FROM sqlite_master WHERE name='ix_job_photo_project_pair'")) { assertTrue(r.next()); assertEquals(0,r.getInt(1)); }
      try (ResultSet r = s.executeQuery("SELECT recipe_json FROM edit_revision WHERE id='r1'")) { assertTrue(r.next()); assertEquals(LEGACY_JSON,r.getString(1)); }
      s.execute("DROP TABLE culling_run");
    }
    try (Database db = new Database(new Store(temp.toString()))) { db.validate(); }
  }

  @Test
  void startupRecoveryPreservesRegisteredFilesAndQuarantinesOnlyOrphans() throws Exception {
    Store store = new Store(temp.toString());
    try (Database db = new Database(store)) {
      store.prepare("originals/known.png");
      Files.writeString(store.resolve("originals/known.png"), "keep");
      store.prepare("renders/crashed/out.png");
      Files.writeString(store.resolve("renders/crashed/out.png"), "orphan");
      store.prepare("tmp/running/attempt/out.png");
      Files.writeString(store.resolve("tmp/running/attempt/out.png"), "temp");
      for (String id : List.of("known", "missing"))
        db.execute(
            "INSERT INTO file_blob(id,storage_key,sha256,byte_size,kind,mime_type,state,created_at)"
                + " VALUES(?,?,?,4,'ORIGINAL','image/png','READY','now')",
            id,
            "originals/" + id + ".png",
            "a".repeat(64));
      StorageRecovery.reconcile(db, store);
      assertEquals("keep", Files.readString(store.resolve("originals/known.png")));
      assertEquals("temp", Files.readString(store.resolve("tmp/running/attempt/out.png")));
      assertEquals(
          "MISSING", db.one("SELECT state FROM file_blob WHERE id='missing'").get("state"));
      assertFalse(Files.exists(store.resolve("renders/crashed/out.png")));
      try (var files = Files.walk(store.resolve("quarantine"))) {
        var orphan = files.filter(Files::isRegularFile).toList();
        assertEquals(1, orphan.size());
        assertEquals("orphan", Files.readString(orphan.get(0)));
      }
      StorageRecovery.reconcile(db, store);
    }
  }
}

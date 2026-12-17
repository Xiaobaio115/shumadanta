package cn.digitaltart.studio;

import java.nio.file.*;
import java.util.*;

/** Fault injection exists only in test code; production migration SQL and Database stay intact. */
public final class R43MigrationProbe {
  static final ThreadLocal<java.util.function.BiConsumer<Database,String>> OBSERVER = new ThreadLocal<>();
  static final class ObservedDatabase extends Database {
    ObservedDatabase(Store store) throws Exception { super(store); }
    @Override public synchronized int execute(String sql,Object... args) {
      int count=super.execute(sql,args);
      var observer=OBSERVER.get();if(observer!=null)observer.accept(this,sql.trim());return count;
    }
  }
  public static void main(String[] args) throws Exception {
    Path dir=Path.of(args[0]),marker=Path.of(args[1]);String boundary=args[2];
    OBSERVER.set((db,sql) -> {
      boolean hit=boundary.equals("v2-drop") ? sql.equals("DROP TABLE edit_revision;")
        : sql.startsWith("INSERT INTO schema_version VALUES("+(boundary.startsWith("v4")?4:3)+",");
      if(!hit)return;
      try {
        // Prove the pre-upgrade snapshot already exists before this uncommitted boundary.
        Path saved=R43MigrationFixture.backup(dir,boundary.equals("v2-drop")?1:boundary.startsWith("v4")?3:2);
        Map<String,Object> state=new LinkedHashMap<>();state.put("boundary",boundary);state.put("sql",sql);
        state.put("backup",saved.toString());state.put("backupBytes",Files.size(saved));
        state.put("uncommittedSchemaVersion",db.one("SELECT MAX(version) AS v FROM schema_version").get("v"));
        state.put("uncommittedTables",db.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"));
        state.put("pid",ProcessHandle.current().pid());
        Files.writeString(marker,Json.M.writerWithDefaultPrettyPrinter().writeValueAsString(state));
      } catch(Exception e) { throw new IllegalStateException(e); }
      Runtime.getRuntime().halt(73); // No finally, close(), shutdown hook or graceful rollback.
    });
    try(var db=new ObservedDatabase(new Store(dir.toString()))) { throw new AssertionError("Crash boundary not reached"); }
  }
}

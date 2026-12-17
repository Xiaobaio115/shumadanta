package cn.digitaltart.studio;

import java.io.IOException;
import java.nio.file.*;
import java.util.*;

/** Runs before requests/workers can use storage, under the exclusive Database lock. */
final class StorageRecovery {
  private StorageRecovery() {}

  static void reconcile(Database db, Store store) {
    Set<String> registered = new HashSet<>();
    int missing = 0, quarantined = 0;
    for (Map<String, Object> blob : db.query("SELECT id,storage_key,state FROM file_blob")) {
      String key = Catalog.s(blob, "storage_key");
      registered.add(key);
      if (!Files.isRegularFile(store.resolve(key), LinkOption.NOFOLLOW_LINKS)) {
        db.execute("UPDATE file_blob SET state='MISSING' WHERE id=?", blob.get("id"));
        missing++;
      }
    }
    BatchDownloads.removeAbandonedArchives(store, registered);
    String quarantineRoot = "quarantine/orphans/" + Json.id() + "/";
    for (String folder : List.of("originals", "renders", "exports")) {
      Path directory = store.resolve(folder);
      if (!Files.isDirectory(directory, LinkOption.NOFOLLOW_LINKS)) continue;
      try (var files = Files.walk(directory)) {
        for (Path file :
            files.filter(p -> Files.isRegularFile(p, LinkOption.NOFOLLOW_LINKS)).toList()) {
          String key = store.root.relativize(file).toString().replace('\\', '/');
          if (!registered.contains(key)) {
            store.move(key, quarantineRoot + key);
            quarantined++;
          }
        }
      } catch (IOException e) {
        throw new IllegalStateException("Storage reconciliation failed", e);
      }
    }
    if (missing > 0 || quarantined > 0) {
      org.slf4j.LoggerFactory.getLogger(StorageRecovery.class)
          .warn("Storage reconciliation: missing={}, quarantined={}", missing, quarantined);
    }
  }
}

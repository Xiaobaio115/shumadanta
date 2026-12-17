package cn.digitaltart.studio;

import jakarta.annotation.PreDestroy;
import java.io.*;
import java.nio.channels.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.sql.*;
import java.util.*;
import java.util.function.Supplier;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

@Component
public class Database implements AutoCloseable {
  public static final int CURRENT_VERSION = 4;
  private Connection connection;
  private FileChannel lockChannel;
  private FileLock processLock;

  public Database(Store store) throws Exception {
    try {
      lockChannel =
          FileChannel.open(
              store.resolve("backend.lock"), StandardOpenOption.CREATE, StandardOpenOption.WRITE);
      processLock = lockChannel.tryLock();
      if (processLock == null) throw new IllegalStateException("Data directory is already open");
      connection = DriverManager.getConnection("jdbc:sqlite:" + store.resolve("app.db"));
      execute("PRAGMA busy_timeout=5000");
      execute("PRAGMA foreign_keys=ON");
      execute("PRAGMA journal_mode=WAL");
      if (query("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_version'")
          .isEmpty()) {
        script(resource("001_init.sql"));
      }
      int version =
          ((Number) one("SELECT max(version) AS v FROM schema_version").get("v")).intValue();
      if (version == 1) {
        migrateV2(store);
        version = 2;
      }
      if (version == 2) { migrateV3(store); version = 3; }
      if (version == 3) { migrateV4(store); version = 4; }
      if (version != CURRENT_VERSION) throw new IllegalStateException("Unsupported database schema version");
      validate();
    } catch (Exception | Error failure) {
      try {
        close();
      } catch (Exception cleanup) {
        failure.addSuppressed(cleanup);
      }
      throw failure;
    }
  }

  private void migrateV2(Store store) throws IOException {
    Path backup = store.resolve("backups/pre-v2-" + Json.id() + ".db");
    Files.createDirectories(backup.getParent());
    execute("VACUUM INTO '" + backup.toString().replace("'", "''") + "'");
    execute("PRAGMA foreign_keys=OFF");
    execute("BEGIN IMMEDIATE");
    try {
      script(resource("002_recipe_v2_and_organization.sql"));
      validate();
      execute("COMMIT");
    } catch (RuntimeException | IOException failure) {
      try {
        execute("ROLLBACK");
      } catch (Exception cleanup) {
        failure.addSuppressed(cleanup);
      }
      throw failure;
    } finally {
      execute("PRAGMA foreign_keys=ON");
    }
  }

  private void migrateV3(Store store) throws IOException {
    Path backup = store.resolve("backups/pre-v3-" + Json.id() + ".db");
    Files.createDirectories(backup.getParent());
    execute("VACUUM INTO '" + backup.toString().replace("'", "''") + "'");
    execute("BEGIN IMMEDIATE");
    try {
      script(resource("003_local_culling.sql"));
      validate();
      execute("COMMIT");
    } catch (RuntimeException | IOException failure) {
      try {
        execute("ROLLBACK");
      } catch (Exception cleanup) {
        failure.addSuppressed(cleanup);
      }
      throw failure;
    }
  }

  private void migrateV4(Store store) throws IOException {
    Path backup = store.resolve("backups/pre-v4-" + Json.id() + ".db");
    Files.createDirectories(backup.getParent());
    execute("VACUUM INTO '" + backup.toString().replace("'", "''") + "'");
    execute("BEGIN IMMEDIATE");
    try {
      script(resource("004_library_organization.sql"));
      validate();
      execute("COMMIT");
    } catch (RuntimeException | IOException failure) {
      try { execute("ROLLBACK"); } catch (Exception cleanup) { failure.addSuppressed(cleanup); }
      throw failure;
    }
  }

  private String resource(String name) throws IOException {
    try (InputStream in = new ClassPathResource("db/migrations/" + name).getInputStream()) {
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }
  }

  public synchronized void script(String sql) {
    StringBuilder part = new StringBuilder();
    boolean trigger = false;
    for (String line : sql.split("\n")) {
      String trimmed = line.trim();
      if (trimmed.startsWith("--") || trimmed.isBlank()) continue;
      part.append(line).append('\n');
      if (trimmed.toUpperCase(Locale.ROOT).startsWith("CREATE TRIGGER")) trigger = true;
      if (trimmed.endsWith(";") && (!trigger || trimmed.matches("(?i).*END;"))) {
        execute(part.toString());
        part.setLength(0);
        trigger = false;
      }
    }
    if (!part.toString().isBlank()) throw new IllegalArgumentException("Incomplete migration SQL");
  }

  public synchronized void validate() {
    if (!query("PRAGMA foreign_key_check").isEmpty())
      throw new IllegalStateException("Database foreign key check failed");
    if (!"ok".equals(one("PRAGMA integrity_check").values().iterator().next()))
      throw new IllegalStateException("Database integrity check failed");
  }

  public synchronized <T> T tx(Supplier<T> action) {
    execute("BEGIN IMMEDIATE");
    try {
      T out = action.get();
      execute("COMMIT");
      return out;
    } catch (RuntimeException | Error failure) {
      try {
        execute("ROLLBACK");
      } catch (Exception cleanup) {
        failure.addSuppressed(cleanup);
      }
      throw failure;
    }
  }

  public synchronized <T> T read(Supplier<T> action) {
    return action.get();
  }

  public synchronized int execute(String sql, Object... args) {
    try (PreparedStatement statement = connection.prepareStatement(sql)) {
      bind(statement, args);
      statement.execute();
      return statement.getUpdateCount();
    } catch (SQLException e) {
      throw new IllegalStateException("Database operation failed", e);
    }
  }

  public synchronized List<Map<String, Object>> query(String sql, Object... args) {
    try (PreparedStatement statement = connection.prepareStatement(sql)) {
      bind(statement, args);
      try (ResultSet result = statement.executeQuery()) {
        List<Map<String, Object>> rows = new ArrayList<>();
        ResultSetMetaData meta = result.getMetaData();
        while (result.next()) {
          Map<String, Object> row = new LinkedHashMap<>();
          for (int i = 1; i <= meta.getColumnCount(); i++)
            row.put(meta.getColumnLabel(i), result.getObject(i));
          rows.add(row);
        }
        return rows;
      }
    } catch (SQLException e) {
      throw new IllegalStateException("Database query failed", e);
    }
  }

  public Map<String, Object> one(String sql, Object... args) {
    List<Map<String, Object>> rows = query(sql, args);
    return rows.isEmpty() ? null : rows.get(0);
  }

  public Map<String, Object> required(String sql, Object... args) {
    Map<String, Object> row = one(sql, args);
    if (row == null) throw ApiException.missing();
    return row;
  }

  private void bind(PreparedStatement statement, Object[] args) throws SQLException {
    for (int i = 0; i < args.length; i++) statement.setObject(i + 1, args[i]);
  }

  @Override
  @PreDestroy
  public synchronized void close() throws Exception {
    try {
      if (connection != null && !connection.isClosed()) connection.close();
    } finally {
      try {
        if (processLock != null && processLock.isValid()) processLock.release();
      } finally {
        if (lockChannel != null) lockChannel.close();
      }
    }
  }
}

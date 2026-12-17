package cn.digitaltart.studio;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.io.*;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

@Service
public class Catalog {
  private static final String SR_ALPHA_POLICY = "opaque-model-translucent-premultiplied-linear-light-v2";
  // Older SR previews may have dark translucent edges. Keep the artifacts and
  // job history, but don't restore them as the current photo or a saved draft.
  private static final String CURRENT_SR_PREVIEW = """
      AND (coalesce(json_extract(j.request_json,'$.recipe.detail.superResolution.enabled'),0)<>1
        OR EXISTS (SELECT 1 FROM job_attempt sr WHERE sr.id=j.active_attempt_id AND sr.job_id=j.id
          AND sr.state='SUCCEEDED' AND json_extract(sr.metrics_json,'$.superResolutionAlphaPolicy')=?))
      """;

  final Database db;
  final Store store;
  final Recipe recipes;
  final WorkerRegistry workerRegistry = new WorkerRegistry();
  final LibraryOrganization library;

  public Catalog(Database db, Store store, Recipe recipes) {
    this.db = db;
    this.store = store;
    this.recipes = recipes;
    this.library = new LibraryOrganization(this);
  }

  static String now() {
    return Instant.now().toString();
  }

  static Map<String, Object> map(Object... pairs) {
    Map<String, Object> m = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) m.put((String) pairs[i], pairs[i + 1]);
    return m;
  }

  static String s(Map<String, Object> m, String k) {
    return Objects.toString(m.get(k), null);
  }

  static int num(Map<String, Object> m, String k) {
    return ((Number) m.get(k)).intValue();
  }

  public Map<String, Object> createProject(JsonNode body) {
    Json.fields(body, "name");
    String name = Json.text(body, "name").trim();
    if (name.length() > 100) throw ApiException.bad("项目名称最长100字");
    return db.tx(
        () -> {
          String id = Json.id(), time = now();
          db.execute("INSERT INTO project(id,name,created_at) VALUES(?,?,?)", id, name, time);
          return project(db.required("SELECT * FROM project WHERE id=?", id));
        });
  }

  Map<String, Object> project(Map<String, Object> p) {
    return map("id", p.get("id"), "name", p.get("name"), "createdAt", p.get("created_at"));
  }

  public Object projects() {
    return map(
        "items",
        db
            .query("SELECT * FROM project WHERE archived_at IS NULL ORDER BY created_at DESC,id")
            .stream()
            .map(this::project)
            .toList());
  }

  void requireProject(String id) {
    db.required("SELECT id FROM project WHERE id=? AND archived_at IS NULL", id);
  }

  static String idem(String key) {
    if (key == null || key.isBlank() || key.length() > 200)
      throw ApiException.bad("请提供1–200字Idempotency-Key");
    return key;
  }

  record Upload(String name, String key, String hash, long size, String mime) {}

  public Object imports(String projectId, List<MultipartFile> files, String groupName, String key) {
    requireProject(projectId);
    idem(key);
    if (files == null || files.isEmpty() || files.size() > 20)
      throw ApiException.bad("每次导入1–20张照片");
    String label = groupName == null || groupName.isBlank() ? "导入 " + now() : groupName.trim();
    if (label.length() > 100) throw ApiException.bad("导入分组名称过长");
    List<Upload> uploads = new ArrayList<>();
    try {
      for (MultipartFile file : files) {
        if (file.isEmpty()) throw ApiException.bad("不能导入空文件");
        String name = Store.safeName(file.getOriginalFilename());
        String ext =
            name.contains(".")
                ? name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT)
                : "";
        if (!Set.of(
                "jpg", "jpeg", "png", "dng", "cr2", "cr3", "nef", "nrw", "arw", "srf", "sr2", "orf",
                "rw2", "raf", "pef", "srw", "raw")
            .contains(ext)) throw ApiException.bad("仅支持JPEG/PNG和RAW文件");
        String storage = "originals/" + Json.id() + "." + ext;
        store.prepare(storage);
        try (InputStream in = file.getInputStream()) {
          Files.copy(in, store.resolve(storage));
        }
        String mime =
            Set.of("jpg", "jpeg").contains(ext)
                ? "image/jpeg"
                : ext.equals("png") ? "image/png" : "application/octet-stream";
        uploads.add(
            new Upload(
                name,
                storage,
                store.hash(store.resolve(storage)),
                Files.size(store.resolve(storage)),
                mime));
      }
      String requestHash =
          Json.hash(
              Json.str(uploads.stream().map(u -> List.of(u.name, u.hash, u.size)).toList())
                  + Objects.toString(groupName, ""));
      String idemKey = "import:" + projectId + ":" + key;
      return db.tx(
          () -> {
            Map<String, Object> previous =
                db.one("SELECT * FROM import_group WHERE idempotency_key=?", idemKey);
            if (previous != null) {
              if (!requestHash.equals(previous.get("request_hash")))
                throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "同一请求键的导入内容已改变");
              cleanupUploads(uploads);
              return Json.read(s(previous, "response_json"));
            }
            String group = Json.id(), time = now();
            List<String> photos = new ArrayList<>(), jobs = new ArrayList<>();
            db.execute(
                "INSERT INTO"
                    + " import_group(id,project_id,name,idempotency_key,request_hash,response_json,created_at)"
                    + " VALUES(?,?,?,?,?,'{}',?)",
                group,
                projectId,
                label,
                idemKey,
                requestHash,
                time);
            for (Upload u : uploads) {
              String blob = Json.id(), photo = Json.id();
              db.execute(
                  "INSERT INTO"
                      + " file_blob(id,storage_key,sha256,byte_size,kind,mime_type,state,created_at)"
                      + " VALUES(?,?,?,?,'ORIGINAL',?,'READY',?)",
                  blob,
                  u.key,
                  u.hash,
                  u.size,
                  u.mime,
                  time);
              db.execute(
                  "INSERT INTO"
                      + " photo_asset(id,project_id,original_blob_id,display_name,import_state,created_at)"
                      + " VALUES(?,?,?,?,'PENDING',?)",
                  photo,
                  projectId,
                  blob,
                  u.name,
                  time);
              db.execute("INSERT INTO photo_organization(photo_id) VALUES(?)", photo);
              db.execute(
                  "INSERT INTO photo_import_source(photo_id,project_id,group_id) VALUES(?,?,?)",
                  photo,
                  projectId,
                  group);
              String job =
                  enqueue(
                      projectId,
                      photo,
                      null,
                      "INGEST",
                      Json.obj().put("pipelineVersion", "dual-v2"),
                      80);
              photos.add(photo);
              jobs.add(job);
            }
            Object response =
                map(
                    "importGroupId",
                    group,
                    "photoIds",
                    photos,
                    "ingestJobIds",
                    jobs,
                    "rejected",
                    List.of());
            db.execute(
                "UPDATE import_group SET response_json=? WHERE id=?", Json.str(response), group);
            return response;
          });
    } catch (IOException e) {
      cleanupUploads(uploads);
      throw new ApiException(500, "STORAGE_ERROR", "导入写入失败");
    } catch (RuntimeException e) {
      cleanupUploads(uploads);
      throw e;
    }
  }

  private void cleanupUploads(List<Upload> uploads) {
    for (Upload u : uploads)
      try {
        Files.deleteIfExists(store.resolve(u.key));
      } catch (IOException ignored) {
      }
  }

  String enqueue(
      String projectId,
      String photo,
      String revision,
      String type,
      JsonNode request,
      int priority) {
    JsonNode recipe = request.path("recipe");
    Map<String, Object> background = ImageBackground.input(this, projectId, recipe);
    if (Set.of("PREVIEW", "EXPORT").contains(type)
        && (ImageBackground.required(recipe) || Recipe.requiresProtectedClarity(recipe) || Recipe.requiresColorDenoise(recipe) || recipe.has("advancedColor") || Recipe.requiresParametricReshape(recipe) || Recipe.requiresSuperResolution(recipe) || Recipe.requiresSharedFaceProtection(recipe) || Recipe.requiresFaceProtection(recipe)
            || Recipe.requiresSkinRange(recipe)
            || Recipe.requiresSubjectSegment(recipe)))
      workerRegistry.requireRender(type, Culling.decoder(row(photo)), recipe, ImageBackground.decoder(background));
    String id = Json.id(), time = now();
    db.execute(
        "INSERT INTO"
            + " job(id,project_id,photo_id,revision_id,type,state,priority,request_json,idempotency_key,created_at,updated_at)"
            + " VALUES(?,?,?,?,?,'QUEUED',?,?,?,?,?)",
        id,
        projectId,
        photo,
        revision,
        type,
        priority,
        Json.str(request),
        Json.id(),
        time,
        time);
    return id;
  }

  Map<String, Object> row(String id) {
    return db.required(
        "SELECT p.*,b.sha256,b.storage_key,b.mime_type,b.byte_size FROM photo_asset p JOIN"
            + " file_blob b ON b.id=p.original_blob_id WHERE p.id=? AND p.archived_at IS NULL",
        id);
  }

  Map<String, Object> revision(String id, String photo) {
    return revisionView(
        db.required("SELECT * FROM edit_revision WHERE id=? AND photo_id=?", id, photo));
  }

  Map<String, Object> revisionView(Map<String, Object> r) {
    return map(
        "id",
        r.get("id"),
        "photoId",
        r.get("photo_id"),
        "parentId",
        r.get("parent_id"),
        "seq",
        r.get("seq"),
        "recipeVersion",
        r.get("recipe_version"),
        "recipe",
        Json.read(s(r, "recipe_json")),
        "recipeHash",
        r.get("recipe_hash"),
        "label",
        r.get("label"),
        "createdAt",
        r.get("created_at"));
  }

  Map<String, Object> organization(String id) {
    return library.organization(id);
  }

  public Map<String, Object> photo(String id) {
    return db.read(() -> photoView(row(id), true));
  }

  Map<String, Object> photoView(Map<String, Object> p, boolean detail) {
    String id = s(p, "id");
    JsonNode meta = Json.read(s(p, "metadata_json"));
    String mime = s(p, "mime_type");
    String format =
        meta.path("format")
            .asText(mime.equals("image/jpeg") ? "JPEG" : mime.equals("image/png") ? "PNG" : "RAW");
    Map<String, Object> thumb =
        db.one(
            "SELECT a.id FROM artifact a JOIN job j ON j.id=a.job_id JOIN file_blob b ON"
                + " b.id=a.blob_id WHERE j.photo_id=? AND a.role='THUMBNAIL' AND b.state='READY'"
                + " ORDER BY a.created_at DESC LIMIT 1",
            id);
    Map<String, Object> preview =
        db.one(
            "SELECT a.id,coalesce(json_extract(j.request_json,'$.previewQuality'),'EXACT')"
                + " AS preview_quality FROM artifact a JOIN job j ON j.id=a.job_id JOIN file_blob b ON"
                + " b.id=a.blob_id WHERE j.photo_id=? AND j.revision_id=? AND a.role='PREVIEW' AND"
                + " json_extract(j.request_json,'$.draftHash') IS NULL AND b.state='READY' "
                + CURRENT_SR_PREVIEW + " ORDER BY a.created_at DESC LIMIT 1",
            id,
            p.get("current_revision_id"), SR_ALPHA_POLICY);
    if (preview == null && p.get("current_revision_id") != null) {
      Map<String, Object> rev =
          db.one("SELECT seq,parent_id,recipe_version,recipe_json,created_at FROM edit_revision WHERE id=?",
              p.get("current_revision_id"));
      if (rev != null && num(rev, "seq") == 0)
        preview =
            db.one(
                "SELECT a.id,'EXACT' AS preview_quality FROM artifact a JOIN job j ON j.id=a.job_id JOIN file_blob b ON"
                    + " b.id=a.blob_id WHERE j.photo_id=? AND a.role='PROXY' AND b.state='READY'"
                    + " ORDER BY a.created_at DESC LIMIT 1",
                id);
      else if (rev != null && num(rev, "recipe_version") == 2 && rev.get("parent_id") != null) {
        // insertRevision stores canonical recipe_json. Only the parent's completed full-size
        // EXACT draft can represent this saved head. The job and its provenance stay intact.
        String key = previewRenderKey(s(rev, "recipe_json"), 1600, "EXACT");
        preview = db.one("""
            SELECT a.id,'EXACT' AS preview_quality FROM job j
            JOIN artifact a ON a.job_id=j.id AND a.role='PREVIEW'
            JOIN file_blob b ON b.id=a.blob_id AND b.state='READY'
            WHERE j.photo_id=? AND j.revision_id=? AND j.type='PREVIEW' AND j.state='SUCCEEDED'
              AND j.updated_at<=? AND json_extract(j.request_json,'$.draftHash') IS NOT NULL
              AND json_type(j.request_json,'$.detailRegion') IS NULL
              AND json_extract(j.request_json,'$.previewQuality')='EXACT'
              AND json_extract(j.request_json,'$.renderKey')=?
            """ + CURRENT_SR_PREVIEW + " ORDER BY a.created_at DESC,a.id DESC LIMIT 1",
            id, rev.get("parent_id"), rev.get("created_at"), key, SR_ALPHA_POLICY);
      }
    }
    String processing = "READY";
    if ("PENDING".equals(p.get("import_state"))) processing = "IMPORTING";
    else if ("FAILED".equals(p.get("import_state"))) processing = "FAILED";
    else {
      Map<String, Object> latest =
          db.one(
              "SELECT state FROM job WHERE photo_id=? AND revision_id=? AND type='PREVIEW' AND"
                  + " json_extract(request_json,'$.draftHash') IS NULL ORDER BY created_at DESC,id"
                  + " DESC LIMIT 1",
              id,
              p.get("current_revision_id"));
      if (latest != null
          && !Set.of("SUCCEEDED", "FAILED", "CANCELLED").contains(s(latest, "state")))
        processing = "PROCESSING";
      else if (latest != null && "FAILED".equals(latest.get("state"))) processing = "FAILED";
      else if (preview == null) processing = "STALE";
    }
    Map<String, Object> out =
        map(
            "id",
            id,
            "photoId",
            id,
            "projectId",
            p.get("project_id"),
            "displayName",
            p.get("display_name"),
            "importState",
            p.get("import_state"),
            "format",
            format,
            "isRaw",
            format.equals("RAW"),
            "width",
            meta.has("width") ? meta.get("width").asInt() : null,
            "height",
            meta.has("height") ? meta.get("height").asInt() : null,
            "orientation",
            meta.path("orientation").asInt(1),
            "metadata",
            meta,
            "currentRevisionId",
            p.get("current_revision_id"),
            "version",
            p.get("version"),
            "organization",
            organization(id),
            "thumbnailArtifactId",
            thumb == null ? null : thumb.get("id"),
            "previewArtifactId",
            preview == null ? null : preview.get("id"),
            "previewQuality",
            preview == null ? null : preview.get("preview_quality"),
            "processingState",
            processing,
            "createdAt",
            p.get("created_at"));
    if (detail)
      out.put(
          "currentRevision",
          p.get("current_revision_id") == null ? null : revision(s(p, "current_revision_id"), id));
    return out;
  }

  public Object photos(String projectId, Map<String, String> query) {
    return db.read(
        () -> {
          requireProject(projectId);
          Set<String> allowed =
              Set.of(
                  "q",
                  "importGroupId",
                  "favorite",
                  "minRating",
                  "flag", "colorLabel", "tag", "albumId",
                  "format",
                  "processingState",
                  "sort",
                  "cursor",
                  "limit");
          for (String k : query.keySet())
            if (!allowed.contains(k)) throw ApiException.bad("不支持筛选: " + k);
          int limit = parseInt(query.getOrDefault("limit", "100"), 1, 100);
          int rating = parseInt(query.getOrDefault("minRating", "0"), 0, 5);
          String sort = query.getOrDefault("sort", "createdAt");
          if (!Set.of("createdAt", "name").contains(sort)) throw ApiException.bad("不支持排序");
          String format = query.get("format"),
              state = query.get("processingState"),
              favorite = query.get("favorite");
          if (format != null && !Set.of("JPEG", "PNG", "RAW").contains(format))
            throw ApiException.bad("格式筛选错误");
          if (state != null
              && !Set.of("IMPORTING", "PROCESSING", "FAILED", "READY", "STALE").contains(state))
            throw ApiException.bad("处理状态筛选错误");
          if (favorite != null && !Set.of("true", "false").contains(favorite))
            throw ApiException.bad("favorite筛选错误");
          StringBuilder sql =
              new StringBuilder(
                  "SELECT p.*,b.sha256,b.storage_key,b.mime_type,b.byte_size FROM photo_asset p"
                      + " JOIN file_blob b ON b.id=p.original_blob_id JOIN photo_organization o ON"
                      + " o.photo_id=p.id LEFT JOIN photo_import_source src ON src.photo_id=p.id"
                      + " WHERE p.project_id=? AND p.archived_at IS NULL AND o.rating>=?");
          List<Object> args = new ArrayList<>(List.of(projectId, rating));
          if (query.containsKey("q")) {
            sql.append(" AND instr(lower(p.display_name),lower(?))>0");
            args.add(query.get("q"));
          }
          if (favorite != null) {
            sql.append(" AND o.favorite=?");
            args.add(Boolean.parseBoolean(favorite) ? 1 : 0);
          }
          if (query.containsKey("importGroupId")) {
            sql.append(" AND src.group_id=?");
            args.add(query.get("importGroupId"));
          }
          for (String key : List.of("flag", "colorLabel")) {
            if (!query.containsKey(key)) continue;
            if (!(key.equals("flag") ? LibraryOrganization.FLAGS : LibraryOrganization.COLORS).contains(query.get(key)))
              throw ApiException.bad(key + "筛选错误");
            sql.append(key.equals("flag") ? " AND o.flag=?" : " AND o.color_label=?"); args.add(query.get(key));
          }
          if (query.containsKey("tag")) {
            String tag=query.get("tag").strip();
            if(tag.isEmpty() || tag.length()>40) throw ApiException.bad("标签筛选错误");
            sql.append(" AND EXISTS(SELECT 1 FROM photo_tag t WHERE t.photo_id=p.id AND t.tag=?)"); args.add(tag);
          }
          if (query.containsKey("albumId")) {
            sql.append(" AND EXISTS(SELECT 1 FROM album_photo m JOIN library_album a ON a.id=m.album_id WHERE m.photo_id=p.id AND m.album_id=? AND a.project_id=p.project_id AND a.archived_at IS NULL)"); args.add(query.get("albumId"));
          }
          String col = sort.equals("name") ? "p.display_name" : "p.created_at";
          String filterHash =
              Json.hash(
                  Json.canonical(
                      Json.M.valueToTree(
                          new TreeMap<>(
                              query.entrySet().stream()
                                  .filter(e -> !Set.of("cursor", "limit").contains(e.getKey()))
                                  .collect(
                                      java.util.stream.Collectors.toMap(
                                          Map.Entry::getKey, Map.Entry::getValue))))));
          if (query.containsKey("cursor")) {
            try {
              JsonNode c =
                  Json.read(
                      new String(
                          Base64.getUrlDecoder().decode(query.get("cursor")),
                          java.nio.charset.StandardCharsets.UTF_8));
              if (!filterHash.equals(c.path("filter").asText()))
                throw ApiException.bad("筛选已变化，请重置游标");
              sql.append(" AND (" + col + ">? OR (" + col + "=? AND p.id>?))");
              args.add(c.path("value").asText());
              args.add(c.path("value").asText());
              args.add(c.path("id").asText());
            } catch (IllegalArgumentException e) {
              throw ApiException.bad("游标错误");
            }
          }
          sql.append(" ORDER BY " + col + ",p.id");
          List<Map<String, Object>> items = new ArrayList<>();
          String next = null;
          for (Map<String, Object> r : db.query(sql.toString(), args.toArray())) {
            Map<String, Object> v = photoView(r, false);
            if (format != null && !format.equals(v.get("format"))) continue;
            if (state != null && !state.equals(v.get("processingState"))) continue;
            if (items.size() == limit) {
              Map<String, Object> last = items.get(items.size() - 1);
              next =
                  Base64.getUrlEncoder()
                      .withoutPadding()
                      .encodeToString(
                          Json.str(
                                  map(
                                      "filter",
                                      filterHash,
                                      "value",
                                      last.get(sort.equals("name") ? "displayName" : "createdAt"),
                                      "id",
                                      last.get("id")))
                              .getBytes(java.nio.charset.StandardCharsets.UTF_8));
              break;
            }
            items.add(v);
          }
          return map("items", items, "nextCursor", next);
        });
  }

  static int parseInt(String value, int min, int max) {
    try {
      int n = Integer.parseInt(value);
      if (n < min || n > max) throw new NumberFormatException();
      return n;
    } catch (NumberFormatException e) {
      throw ApiException.bad("数值范围错误");
    }
  }

  public Object revisions(String id) {
    row(id);
    return map(
        "items",
        db.query("SELECT * FROM edit_revision WHERE photo_id=? ORDER BY seq", id).stream()
            .map(this::revisionView)
            .toList());
  }

  void checkVersion(Map<String, Object> p, String header) {
    if (num(p, "version") != Json.match(header)) throw ApiException.conflict("照片已更改，请刷新并保留草稿");
  }

  void ready(Map<String, Object> p) {
    if (!"READY".equals(p.get("import_state")))
      throw new ApiException(409, "PHOTO_NOT_READY", "照片尚未解码完成");
  }

  ObjectNode normalize(JsonNode recipe, Map<String, Object> p) {
    ObjectNode normalized = recipes.normalize(
        recipe,
        s(p, "id"),
        s(p, "sha256"),
        Json.read(s(p, "metadata_json")).path("orientation").asInt(1));
    ImageBackground.input(this, s(p, "project_id"), normalized);
    return normalized;
  }

  public Object saveRevision(String photo, JsonNode body, String match) {
    Json.fields(body, "parentId", "recipe", "label", "faceLandmarksJobId");
    return db.tx(
        () -> {
          Map<String, Object> p = row(photo);
          ready(p);
          checkVersion(p, match);
          String parent = Json.text(body, "parentId");
          if (!parent.equals(p.get("current_revision_id")))
            throw ApiException.conflict("父版本不是当前版本");
          ObjectNode r = normalize(body.get("recipe"), p);
          FaceGeometryGuard.check(this, p, parent, body, r);
          String label = body.path("label").asText("编辑").trim();
          if (label.isEmpty() || label.length() > 100) throw ApiException.bad("版本标签长度错误");
          String id = insertRevision(photo, parent, r, label);
          db.execute(
              "UPDATE photo_asset SET current_revision_id=?,version=version+1 WHERE id=?",
              id,
              photo);
          return map("revision", revision(id, photo), "photo", photo(photo));
        });
  }

  String insertRevision(String photo, String parent, JsonNode recipe, String label) {
    String id = Json.id();
    Map<String, Object> n =
        db.one("SELECT coalesce(max(seq),-1)+1 AS n FROM edit_revision WHERE photo_id=?", photo);
    db.execute(
        "INSERT INTO"
            + " edit_revision(id,photo_id,parent_id,seq,recipe_version,recipe_json,recipe_hash,label,created_at)"
            + " VALUES(?,?,?,?,2,?,?,?,?)",
        id,
        photo,
        parent,
        n.get("n"),
        Json.canonical(recipe),
        Json.hash(Json.canonical(recipe)),
        label,
        now());
    return id;
  }

  public Object moveRevision(String photo, JsonNode body, String match) {
    Json.fields(body, "revisionId");
    return db.tx(
        () -> {
          Map<String, Object> p = row(photo);
          ready(p);
          checkVersion(p, match);
          String id = Json.text(body, "revisionId");
          revision(id, photo);
          db.execute(
              "UPDATE photo_asset SET current_revision_id=?,version=version+1 WHERE id=?",
              id,
              photo);
          return map("photo", photo(photo));
        });
  }

  public Object organize(String photo, JsonNode body, String match) {
    return library.organize(photo, body, match);
  }

  JsonNode renderableRevision(String photo, String revision) {
    Map<String, Object> r = revision(revision, photo);
    if (((Number) r.get("recipeVersion")).intValue() != 2)
      throw new ApiException(400, "LEGACY_RENDER_UNAVAILABLE", "M1保留v1历史，旧算子当前不能重新渲染");
    return (JsonNode) r.get("recipe");
  }

  private static String previewRenderKey(String canonicalRecipe, int edge, String quality) {
    String input = canonicalRecipe + "|" + edge + "|8bit-srgb-cpu-m1";
    return Json.hash(input + (quality.equals("FAST") ? "|previewQuality=FAST|sampling=alpha-crop-v2" : ""));
  }

  static final int DETAIL_EDGE = 256;

  private static ObjectNode detailRegion(JsonNode region, int edge, String quality) {
    if (edge != DETAIL_EDGE || !"EXACT".equals(quality))
      throw ApiException.bad("detailRegion仅支持EXACT且maxEdge=256的草稿预览");
    Json.fields(region, "x", "y");
    ObjectNode result = Json.obj();
    for (String axis : List.of("x", "y")) {
      JsonNode value = region.path(axis);
      double center = value.doubleValue();
      if (!value.isNumber() || !Double.isFinite(center) || center < 0 || center > 1)
        throw ApiException.bad("detailRegion." + axis + "需要0到1的有限数值");
      result.put(axis, center == 0 ? 0.0 : center);
    }
    return result;
  }

  public Object preview(String photo, JsonNode body, String match, boolean draft) {
    Json.fields(
        body,
        draft
            ? new String[] {"basisRevisionId", "recipe", "draftHash", "maxEdge", "previewQuality", "faceLandmarksJobId", "detailRegion"}
            : new String[] {"revisionId", "maxEdge", "previewQuality"});
    String quality = body.has("previewQuality") ? Json.text(body, "previewQuality") : "EXACT";
    if (!Set.of("EXACT", "FAST").contains(quality))
      throw ApiException.bad("previewQuality仅支持EXACT/FAST");
    return db.tx(
        () -> {
          Map<String, Object> p = row(photo);
          ready(p);
          String revision = Json.text(body, draft ? "basisRevisionId" : "revisionId");
          JsonNode recipe;
          if (draft) {
            checkVersion(p, match);
            if (!revision.equals(p.get("current_revision_id")))
              throw ApiException.conflict("草稿基线已改变");
            recipe = normalize(body.get("recipe"), p);
            FaceGeometryGuard.check(this, p, revision, body, recipe);
          } else recipe = renderableRevision(photo, revision);
          int edge = Json.integer(body, "maxEdge", 1600, 64, 1600);
          String renderKey = previewRenderKey(Json.canonical(recipe), edge, quality);
          ObjectNode request = Json.obj();
          request.set("recipe", recipe);
          if (body.has("detailRegion")) {
            ObjectNode region = detailRegion(body.get("detailRegion"), edge, quality);
            request.set("detailRegion", region);
            renderKey = Json.hash("detailRegion-v1|" + renderKey + "|" + Json.canonical(region));
          }
          request.put("maxEdge", edge).put("renderKey", renderKey).put("previewQuality", quality);
          if (draft) {
            String draftHash =
                body.has("draftHash")
                    ? Json.text(body, "draftHash")
                    : Json.hash(Json.canonical(recipe));
            if (draftHash.length() > 128) throw ApiException.bad("draftHash过长");
            request.put("draftHash", draftHash).put("basisRevisionId", revision);
          }
          String id = enqueue(s(p, "project_id"), photo, revision, "PREVIEW", request, 100);
          Map<String, Object> out =
              map("jobId", id, "renderKey", renderKey, "revisionId", revision, "previewQuality", quality);
          if (draft) out.put("draftHash", request.get("draftHash").asText());
          return out;
        });
  }

  public Object exportBatch(JsonNode body, String key) {
    Json.fields(body, "projectId", "items", "options");
    String project = Json.text(body, "projectId");
    idem(key);
    JsonNode items = body.path("items"), options = body.path("options");
    if (!items.isArray() || items.isEmpty() || items.size() > 20)
      throw ApiException.bad("一次导出1–20张照片");
    // Validate even idempotent replays; preview-only fields must never enter exports.
    for (JsonNode item : items) Json.fields(item, "photoId", "revisionId");
    Json.fields(options, "format", "quality");
    String format = Json.text(options, "format");
    if (!Set.of("JPEG", "PNG").contains(format)) throw ApiException.bad("导出格式仅支持JPEG/PNG");
    int quality = Json.integer(options, "quality", 95, 1, 100);
    ObjectNode normalized = Json.obj().put("format", format).put("quality", quality);
    String idemKey = "export:" + project + ":" + key;
    return db.tx(
        () -> {
          requireProject(project);
          Map<String, Object> existing =
              db.one("SELECT * FROM export_batch WHERE idempotency_key=?", idemKey);
          if (existing != null) {
            List<Map<String, Object>> saved =
                db.query(
                    "SELECT photo_id,revision_id FROM export_item WHERE batch_id=? ORDER BY"
                        + " photo_id",
                    existing.get("id"));
            List<String> old =
                saved.stream()
                    .map(r -> s(r, "photo_id") + ":" + s(r, "revision_id"))
                    .sorted()
                    .toList();
            List<String> wanted = new ArrayList<>();
            items.forEach(
                i -> wanted.add(i.path("photoId").asText() + ":" + i.path("revisionId").asText()));
            Collections.sort(wanted);
            if (!old.equals(wanted) || !Json.read(s(existing, "options_json")).equals(normalized))
              throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "导出请求键已被不同内容使用");
            return batch(s(existing, "id"));
          }
          String batch = Json.id();
          db.execute(
              "INSERT INTO export_batch(id,project_id,options_json,idempotency_key,created_at)"
                  + " VALUES(?,?,?,?,?)",
              batch,
              project,
              Json.str(normalized),
              idemKey,
              now());
          Set<String> seen = new HashSet<>();
          for (JsonNode item : items) {
            String photo = Json.text(item, "photoId"), revision = Json.text(item, "revisionId");
            if (!seen.add(photo)) throw ApiException.bad("导出照片不能重复");
            Map<String, Object> p = row(photo);
            ready(p);
            if (!project.equals(p.get("project_id"))) throw ApiException.bad("导出照片不属于项目");
            JsonNode recipe = renderableRevision(photo, revision);
            String name = Store.safeName(s(p, "display_name"));
            int dot = name.lastIndexOf('.');
            if (dot > 0) name = name.substring(0, dot);
            name = name + "-" + photo.substring(0, 8) + (format.equals("PNG") ? ".png" : ".jpg");
            ObjectNode request = Json.obj().put("outputName", name).put("batchId", batch);
            request.set("recipe", recipe);
            request.set("options", normalized);
            String job = enqueue(project, photo, revision, "EXPORT", request, 20);
            db.execute(
                "INSERT INTO export_item(id,batch_id,photo_id,revision_id,job_id,output_name)"
                    + " VALUES(?,?,?,?,?,?)",
                Json.id(),
                batch,
                photo,
                revision,
                job,
                name);
          }
          return batch(batch);
        });
  }

  public Object batch(String id) {
    return db.read(
        () -> {
          Map<String, Object> b = db.required("SELECT * FROM export_batch WHERE id=?", id);
          List<Object> items = new ArrayList<>();
          for (Map<String, Object> r :
              db.query(
                  "SELECT e.*,j.state FROM export_item e JOIN job j ON j.id=e.job_id WHERE"
                      + " e.batch_id=? ORDER BY e.output_name",
                  id))
            items.add(
                map(
                    "id",
                    r.get("id"),
                    "photoId",
                    r.get("photo_id"),
                    "revisionId",
                    r.get("revision_id"),
                    "jobId",
                    r.get("job_id"),
                    "outputName",
                    r.get("output_name"),
                    "state",
                    r.get("state"),
                    "artifacts",
                    artifacts(s(r, "job_id"))));
          return map(
              "id",
              id,
              "projectId",
              b.get("project_id"),
              "options",
              Json.read(s(b, "options_json")),
              "createdAt",
              b.get("created_at"),
              "items",
              items);
        });
  }

  List<Map<String, Object>> artifacts(String job) {
    return db
        .query(
            "SELECT b.*,a.id,a.role FROM artifact a JOIN file_blob b ON b.id=a.blob_id WHERE"
                + " a.job_id=? ORDER BY a.role",
            job)
        .stream()
        .map(
            r ->
                map(
                    "id",
                    r.get("id"),
                    "role",
                    r.get("role"),
                    "mime",
                    r.get("mime_type"),
                    "width",
                    r.get("width"),
                    "height",
                    r.get("height"),
                    "size",
                    r.get("byte_size"),
                    "sha256",
                    r.get("sha256"),
                    "url",
                    "/api/v1/artifacts/" + r.get("id") + "/content"))
        .toList();
  }
}

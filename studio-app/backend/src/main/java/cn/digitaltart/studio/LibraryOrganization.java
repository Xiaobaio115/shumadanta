package cn.digitaltart.studio;

import static cn.digitaltart.studio.Catalog.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;

/** Photo-library metadata is independent of recipes, previews and original files. */
final class LibraryOrganization {
  static final Set<String> FLAGS = Set.of("NONE", "PICK", "REJECT");
  static final Set<String> COLORS = Set.of("NONE", "RED", "YELLOW", "GREEN", "BLUE", "PURPLE");
  private final Catalog catalog;
  private final Database db;
  LibraryOrganization(Catalog catalog) { this.catalog = catalog; this.db = catalog.db; }

  Map<String,Object> organization(String id) {
    var r = db.required("SELECT * FROM photo_organization WHERE photo_id=?", id);
    return map("favorite", num(r,"favorite")==1, "rating", r.get("rating"),
      "version", r.get("version"), "flag", r.get("flag"), "colorLabel", r.get("color_label"),
      "tags", db.query("SELECT tag FROM photo_tag WHERE photo_id=? ORDER BY tag", id).stream().map(t -> t.get("tag")).toList(),
      "albumIds", db.query("SELECT a.id FROM library_album a JOIN album_photo m ON m.album_id=a.id WHERE m.photo_id=? AND a.archived_at IS NULL ORDER BY a.id", id).stream().map(a -> a.get("id")).toList());
  }
  Object albums(String project) {
    return db.read(() -> { catalog.requireProject(project); return map("items", db.query(
      "SELECT a.id,a.project_id AS projectId,a.name,a.version,a.created_at AS createdAt,(SELECT count(*) FROM album_photo m JOIN photo_asset p ON p.id=m.photo_id WHERE m.album_id=a.id AND p.archived_at IS NULL) AS photoCount FROM library_album a WHERE a.project_id=? AND a.archived_at IS NULL ORDER BY a.name COLLATE NOCASE,a.id", project)); });
  }
  private Map<String,Object> album(String project, String id) {
    var a = db.one("SELECT * FROM library_album WHERE id=? AND project_id=? AND archived_at IS NULL",id,project);
    if(a==null) throw ApiException.missing(); return a;
  }
  private String albumName(JsonNode body) {
    String name=Json.text(body,"name").strip();
    if(name.isEmpty() || name.length()>100 || name.codePoints().anyMatch(Character::isISOControl)) throw ApiException.bad("相册名称须为1–100字，不能含控制字符");
    return name;
  }
  private void uniqueName(String project,String name,String except) {
    if(db.one("SELECT id FROM library_album WHERE project_id=? AND name=? COLLATE NOCASE AND archived_at IS NULL AND id<>?",project,name,except)!=null)
      throw ApiException.conflict("项目中已有同名相册");
  }
  Object createAlbum(String project,JsonNode body) {
    Json.fields(body,"name"); String name=albumName(body);
    return db.tx(() -> {
      catalog.requireProject(project); uniqueName(project,name,""); String id=Json.id();
      db.execute("INSERT INTO library_album(id,project_id,name,created_at) VALUES(?,?,?,?)",id,project,name,now());
      return map("id",id,"projectId",project,"name",name,"version",0,"photoCount",0);
    });
  }
  Object updateAlbum(String project,String id,JsonNode body,String match) {
    Json.fields(body,"name","archived");
    if(body.size()!=1) throw ApiException.bad("每次只能重命名或归档相册");
    return db.tx(() -> {
      catalog.requireProject(project); var a=album(project,id);
      if(num(a,"version")!=Json.match(match)) throw ApiException.conflict("相册已在其他窗口更新");
      if(body.has("name")) {
        String name=albumName(body); uniqueName(project,name,id);
        db.execute("UPDATE library_album SET name=?,version=version+1 WHERE id=?",name,id);
      } else {
        if(!Json.bool(body,"archived",false)) throw ApiException.bad("仅支持归档现有相册");
        db.execute("UPDATE photo_organization SET version=version+1 WHERE photo_id IN (SELECT photo_id FROM album_photo WHERE album_id=?)",id);
        db.execute("DELETE FROM album_photo WHERE album_id=?",id);
        db.execute("UPDATE library_album SET archived_at=?,version=version+1 WHERE id=?",now(),id);
      }
      return map("id",id,"version",num(a,"version")+1);
    });
  }
  static String enumeration(JsonNode patch,String key,String fallback,Set<String> allowed) {
    String value=patch.has(key)?Json.text(patch,key):fallback;
    if(!allowed.contains(value)) throw ApiException.bad(key+"取值错误"); return value;
  }
  private List<String> strings(JsonNode patch,String key,int max,int length) {
    if(!patch.has(key)) return List.of();
    JsonNode items=patch.get(key);
    if(!items.isArray() || items.size()>max) throw ApiException.bad(key+"列表超限或格式错误");
    Set<String> values=new LinkedHashSet<>();
    for(JsonNode item:items) {
      if(!item.isTextual()) throw ApiException.bad(key+"须为文本列表");
      String text=item.asText().strip();
      if(text.isEmpty() || text.length()>length || text.codePoints().anyMatch(Character::isISOControl)) throw ApiException.bad(key+"包含无效值");
      values.add(text);
    }
    return List.copyOf(values);
  }
  private void validatePatch(JsonNode patch) {
    Json.fields(patch,"favorite","rating","flag","colorLabel","addTags","removeTags","addAlbumIds","removeAlbumIds");
    if(patch.isEmpty()) throw ApiException.bad("请选择要修改的整理属性");
    Json.bool(patch,"favorite",false); Json.integer(patch,"rating",0,0,5);
    enumeration(patch,"flag","NONE",FLAGS); enumeration(patch,"colorLabel","NONE",COLORS);
    for(String key:List.of("addTags","removeTags")) strings(patch,key,30,40);
    for(String key:List.of("addAlbumIds","removeAlbumIds")) strings(patch,key,50,100);
    for(String suffix:List.of("Tags","AlbumIds")) {
      var add=strings(patch,"add"+suffix,suffix.equals("Tags")?30:50,suffix.equals("Tags")?40:100);
      var remove=strings(patch,"remove"+suffix,suffix.equals("Tags")?30:50,suffix.equals("Tags")?40:100);
      if(add.stream().anyMatch(remove::contains)) throw ApiException.bad("不能同时添加和移除同一项");
    }
  }
  private Map<String,Object> apply(String project,String id,JsonNode patch) {
    var o=organization(id);
    db.execute("UPDATE photo_organization SET favorite=?,rating=?,flag=?,color_label=?,version=version+1 WHERE photo_id=?",
      Json.bool(patch,"favorite",(boolean)o.get("favorite"))?1:0,Json.integer(patch,"rating",num(o,"rating"),0,5),
      enumeration(patch,"flag",(String)o.get("flag"),FLAGS),enumeration(patch,"colorLabel",(String)o.get("colorLabel"),COLORS),id);
    for(String tag:strings(patch,"removeTags",30,40)) db.execute("DELETE FROM photo_tag WHERE photo_id=? AND tag=?",id,tag);
    for(String tag:strings(patch,"addTags",30,40)) db.execute("INSERT OR IGNORE INTO photo_tag(photo_id,tag) VALUES(?,?)",id,tag);
    if(num(db.required("SELECT count(*) AS n FROM photo_tag WHERE photo_id=?",id),"n")>30) throw ApiException.bad("每张照片最多30个标签");
    for(String albumId:strings(patch,"removeAlbumIds",50,100)) { album(project,albumId); db.execute("DELETE FROM album_photo WHERE album_id=? AND photo_id=?",albumId,id); }
    for(String albumId:strings(patch,"addAlbumIds",50,100)) { album(project,albumId); db.execute("INSERT OR IGNORE INTO album_photo(album_id,photo_id,project_id) VALUES(?,?,?)",albumId,id,project); }
    if(num(db.required("SELECT count(*) AS n FROM album_photo WHERE photo_id=?",id),"n")>50) throw ApiException.bad("每张照片最多加入50个相册");
    return organization(id);
  }
  Object organize(String id,JsonNode patch,String match) {
    validatePatch(patch);
    return db.tx(() -> {
      var photo=catalog.row(id);
      if(num(organization(id),"version")!=Json.match(match)) throw ApiException.conflict("照片整理属性已更改");
      return apply(s(photo,"project_id"),id,patch);
    });
  }
  Object batch(String project,JsonNode body) {
    Json.fields(body,"targets","patch"); validatePatch(body.get("patch"));
    JsonNode targets=body.path("targets");
    if(!targets.isArray() || targets.isEmpty() || targets.size()>100) throw ApiException.bad("每批需选择1–100张照片");
    return db.tx(() -> {
      catalog.requireProject(project); Set<String> ids=new LinkedHashSet<>();
      for(JsonNode target:targets) {
        Json.fields(target,"photoId","version"); String id=Json.text(target,"photoId");
        if(!ids.add(id)) throw ApiException.bad("照片重复");
        var photo=catalog.row(id); if(!project.equals(photo.get("project_id"))) throw ApiException.bad("不能跨项目整理照片");
        if(!target.has("version")) throw ApiException.bad("缺少照片整理版本");
        if(num(organization(id),"version")!=Json.integer(target,"version",0,0,Integer.MAX_VALUE)) throw ApiException.conflict("选中照片已发生更改，本批未保存，请刷新后重试");
      }
      List<Object> items=new ArrayList<>();
      for(String id:ids) items.add(map("photoId",id,"organization",apply(project,id,body.get("patch"))));
      return map("items",items);
    });
  }
}

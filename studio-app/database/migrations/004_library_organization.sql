-- Photo organization only: no original, recipe, revision or render changes.
ALTER TABLE photo_organization ADD COLUMN flag TEXT NOT NULL DEFAULT 'NONE' CHECK(flag IN ('NONE','PICK','REJECT'));
ALTER TABLE photo_organization ADD COLUMN color_label TEXT NOT NULL DEFAULT 'NONE' CHECK(color_label IN ('NONE','RED','YELLOW','GREEN','BLUE','PURPLE'));
CREATE TABLE photo_tag (
 photo_id TEXT NOT NULL REFERENCES photo_asset(id), tag TEXT NOT NULL CHECK(length(tag) BETWEEN 1 AND 40),
 PRIMARY KEY(photo_id,tag)
);
CREATE INDEX ix_photo_tag_label ON photo_tag(tag,photo_id);
CREATE TABLE library_album (
 id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES project(id),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100), version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0),
 created_at TEXT NOT NULL, archived_at TEXT, UNIQUE(id,project_id)
);
CREATE UNIQUE INDEX ix_album_active_name ON library_album(project_id,name COLLATE NOCASE) WHERE archived_at IS NULL;
CREATE TABLE album_photo (
 album_id TEXT NOT NULL, photo_id TEXT NOT NULL, project_id TEXT NOT NULL,
 PRIMARY KEY(album_id,photo_id),
 FOREIGN KEY(album_id,project_id) REFERENCES library_album(id,project_id),
 FOREIGN KEY(photo_id,project_id) REFERENCES photo_asset(id,project_id)
);
CREATE INDEX ix_album_photo_photo ON album_photo(photo_id,album_id);
INSERT INTO schema_version VALUES(4,strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- Offline migration: runner disables foreign_keys BEFORE BEGIN, backs up v1, validates before COMMIT.
CREATE TABLE edit_revision_new (
 id TEXT PRIMARY KEY NOT NULL, photo_id TEXT NOT NULL REFERENCES photo_asset(id) ON DELETE RESTRICT,
 parent_id TEXT, seq INTEGER NOT NULL CHECK(seq>=0),
 recipe_version INTEGER NOT NULL CHECK(recipe_version IN (1,2)),
 recipe_json TEXT NOT NULL CHECK(json_valid(recipe_json)) CHECK(recipe_version=1 OR (json_type(recipe_json,'$.schemaVersion') IS 'integer' AND json_extract(recipe_json,'$.schemaVersion')=2)),
 recipe_hash TEXT NOT NULL CHECK(length(recipe_hash)=64), label TEXT NOT NULL, created_at TEXT NOT NULL,
 UNIQUE(photo_id,id), UNIQUE(photo_id,seq), CHECK(parent_id IS NULL OR parent_id<>id),
 FOREIGN KEY(photo_id,parent_id) REFERENCES edit_revision(photo_id,id) ON DELETE RESTRICT
);
INSERT INTO edit_revision_new SELECT * FROM edit_revision;
DROP TABLE edit_revision;
ALTER TABLE edit_revision_new RENAME TO edit_revision;
CREATE TRIGGER revision_no_update BEFORE UPDATE ON edit_revision
 BEGIN SELECT RAISE(ABORT,'edit_revision is immutable'); END;
CREATE TRIGGER revision_no_delete BEFORE DELETE ON edit_revision
 BEGIN SELECT RAISE(ABORT,'archive the project; do not delete revisions'); END;
CREATE TABLE photo_organization (
 photo_id TEXT PRIMARY KEY NOT NULL REFERENCES photo_asset(id), favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)),
 rating INTEGER NOT NULL DEFAULT 0 CHECK(rating BETWEEN 0 AND 5), version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0)
);
INSERT INTO photo_organization(photo_id) SELECT id FROM photo_asset;
CREATE UNIQUE INDEX ix_photo_project_pair ON photo_asset(id,project_id);
CREATE TABLE import_group (
 id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES project(id), name TEXT NOT NULL,
 idempotency_key TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, response_json TEXT NOT NULL CHECK(json_valid(response_json)),
 created_at TEXT NOT NULL, UNIQUE(id,project_id)
);
CREATE TABLE photo_import_source (
 photo_id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, group_id TEXT NOT NULL, relative_folder TEXT NOT NULL DEFAULT '',
 FOREIGN KEY(photo_id,project_id) REFERENCES photo_asset(id,project_id),
 FOREIGN KEY(group_id,project_id) REFERENCES import_group(id,project_id)
);
INSERT INTO schema_version VALUES(2,strftime('%Y-%m-%dT%H:%M:%fZ','now'));

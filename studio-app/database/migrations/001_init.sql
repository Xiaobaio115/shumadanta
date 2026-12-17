-- 数码蛋挞 · SQLite schema v1 · 2026-11-23
-- All times: UTC RFC3339 strings, IDs: application generated UUID.
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
BEGIN IMMEDIATE;
CREATE TABLE schema_version (
 version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL
);
CREATE TABLE project (
 id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
 created_at TEXT NOT NULL, archived_at TEXT
);
CREATE TABLE file_blob (
 id TEXT PRIMARY KEY NOT NULL, storage_key TEXT NOT NULL UNIQUE,
 sha256 TEXT NOT NULL CHECK(length(sha256)=64), byte_size INTEGER NOT NULL CHECK(byte_size>=0),
 kind TEXT NOT NULL CHECK(kind IN ('ORIGINAL','PROXY','MASK','RENDER','EXPORT','ARCHIVE','BACKGROUND')),
 mime_type TEXT NOT NULL, width INTEGER CHECK(width>0), height INTEGER CHECK(height>0),
 state TEXT NOT NULL CHECK(state IN ('READY','MISSING','QUARANTINED')),
 created_at TEXT NOT NULL
);
CREATE INDEX ix_blob_hash ON file_blob(sha256,byte_size);
CREATE TABLE photo_asset (
 id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT,
 original_blob_id TEXT NOT NULL REFERENCES file_blob(id) ON DELETE RESTRICT,
 display_name TEXT NOT NULL,
 import_state TEXT NOT NULL CHECK(import_state IN ('PENDING','READY','FAILED')),
 metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),
 current_revision_id TEXT, version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0),
 archived_at TEXT, created_at TEXT NOT NULL,
 FOREIGN KEY(id,current_revision_id) REFERENCES edit_revision(photo_id,id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX ix_photo_project ON photo_asset(project_id,created_at);
CREATE TABLE edit_revision (
 id TEXT PRIMARY KEY NOT NULL, photo_id TEXT NOT NULL REFERENCES photo_asset(id) ON DELETE RESTRICT,
 parent_id TEXT, seq INTEGER NOT NULL CHECK(seq>=0),
 recipe_version INTEGER NOT NULL CHECK(recipe_version=1),
 recipe_json TEXT NOT NULL CHECK(json_valid(recipe_json)),
 recipe_hash TEXT NOT NULL CHECK(length(recipe_hash)=64),
 label TEXT NOT NULL, created_at TEXT NOT NULL,
 UNIQUE(photo_id,id), UNIQUE(photo_id,seq),
 CHECK(parent_id IS NULL OR parent_id<>id),
 FOREIGN KEY(photo_id,parent_id) REFERENCES edit_revision(photo_id,id) ON DELETE RESTRICT
);
CREATE TRIGGER revision_no_update BEFORE UPDATE ON edit_revision
 BEGIN SELECT RAISE(ABORT,'edit_revision is immutable'); END;
CREATE TRIGGER revision_no_delete BEFORE DELETE ON edit_revision
 BEGIN SELECT RAISE(ABORT,'archive the project; do not delete revisions'); END;
CREATE TABLE model_registry (
 id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, version TEXT NOT NULL,
 weight_sha256 TEXT NOT NULL CHECK(length(weight_sha256)=64),
 storage_key TEXT NOT NULL UNIQUE, source_url TEXT NOT NULL,
 code_license TEXT NOT NULL, weight_license TEXT NOT NULL,
 license_evidence TEXT NOT NULL, runtime TEXT NOT NULL,
 review_status TEXT NOT NULL CHECK(review_status IN ('PENDING','APPROVED','BLOCKED')),
 approved_at TEXT, created_at TEXT NOT NULL,
 UNIQUE(name,version,weight_sha256),
 CHECK(review_status<>'APPROVED' OR approved_at IS NOT NULL)
);
CREATE TABLE mask_asset (
 id TEXT PRIMARY KEY NOT NULL, photo_id TEXT NOT NULL REFERENCES photo_asset(id),
 blob_id TEXT NOT NULL REFERENCES file_blob(id),
 basis_revision_id TEXT NOT NULL, coordinate_space TEXT NOT NULL CHECK(coordinate_space='ORIENTED_SOURCE'),
 width INTEGER NOT NULL CHECK(width>0), height INTEGER NOT NULL CHECK(height>0),
 method TEXT NOT NULL, model_id TEXT REFERENCES model_registry(id), created_at TEXT NOT NULL,
 UNIQUE(photo_id,id),
 FOREIGN KEY(photo_id,basis_revision_id) REFERENCES edit_revision(photo_id,id)
);
CREATE TABLE edit_revision_mask (
 photo_id TEXT NOT NULL, revision_id TEXT NOT NULL, mask_id TEXT NOT NULL,
 PRIMARY KEY(revision_id,mask_id),
 FOREIGN KEY(photo_id,revision_id) REFERENCES edit_revision(photo_id,id),
 FOREIGN KEY(photo_id,mask_id) REFERENCES mask_asset(photo_id,id)
);
CREATE TABLE photo_analysis (
 id TEXT PRIMARY KEY NOT NULL, photo_id TEXT NOT NULL REFERENCES photo_asset(id),
 source_pixel_hash TEXT NOT NULL CHECK(length(source_pixel_hash)=64),
 analysis_version TEXT NOT NULL, model_manifest_json TEXT NOT NULL CHECK(json_valid(model_manifest_json)),
 result_json TEXT NOT NULL CHECK(json_valid(result_json)), created_at TEXT NOT NULL,
 UNIQUE(photo_id,source_pixel_hash,analysis_version)
);
CREATE TABLE job (
 id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES project(id),
 photo_id TEXT REFERENCES photo_asset(id), revision_id TEXT,
 type TEXT NOT NULL CHECK(type IN ('INGEST','ANALYZE','PREVIEW','EXPORT','GROUP','ARCHIVE')),
 state TEXT NOT NULL CHECK(state IN ('QUEUED','RUNNING','RETRY_WAIT','CANCEL_REQUESTED','SUCCEEDED','FAILED','CANCELLED')),
 priority INTEGER NOT NULL DEFAULT 0, progress REAL NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 1),
 stage TEXT NOT NULL DEFAULT 'WAITING',
 request_json TEXT NOT NULL CHECK(json_valid(request_json)),
 idempotency_key TEXT NOT NULL UNIQUE,
 active_attempt_id TEXT, lease_until TEXT, not_before TEXT,
 max_attempts INTEGER NOT NULL DEFAULT 3 CHECK(max_attempts BETWEEN 1 AND 5),
 error_code TEXT, error_detail_json TEXT CHECK(error_detail_json IS NULL OR json_valid(error_detail_json)),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 FOREIGN KEY(photo_id,revision_id) REFERENCES edit_revision(photo_id,id),
 FOREIGN KEY(id,active_attempt_id) REFERENCES job_attempt(job_id,id) DEFERRABLE INITIALLY DEFERRED,
 CHECK(revision_id IS NULL OR photo_id IS NOT NULL),
 CHECK(type NOT IN ('PREVIEW','EXPORT') OR revision_id IS NOT NULL),
 CHECK(state NOT IN ('RUNNING','CANCEL_REQUESTED') OR (active_attempt_id IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX ix_job_dispatch ON job(state,not_before,priority DESC,created_at);
CREATE INDEX ix_job_photo ON job(photo_id,revision_id,type);
CREATE TABLE job_attempt (
 id TEXT PRIMARY KEY NOT NULL, job_id TEXT NOT NULL REFERENCES job(id),
 attempt_no INTEGER NOT NULL CHECK(attempt_no>0), lease_token TEXT NOT NULL UNIQUE,
 worker_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('RUNNING','SUCCEEDED','FAILED','CANCELLED','EXPIRED')),
 started_at TEXT NOT NULL, heartbeat_at TEXT NOT NULL, finished_at TEXT,
 error_code TEXT, metrics_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metrics_json)),
 UNIQUE(job_id,attempt_no), UNIQUE(job_id,id)
);
CREATE TABLE job_model (
 job_id TEXT NOT NULL REFERENCES job(id), model_id TEXT NOT NULL REFERENCES model_registry(id),
 PRIMARY KEY(job_id,model_id)
);
CREATE TABLE artifact (
 id TEXT PRIMARY KEY NOT NULL, job_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
 blob_id TEXT NOT NULL REFERENCES file_blob(id), role TEXT NOT NULL,
 pipeline_version TEXT NOT NULL, created_at TEXT NOT NULL,
 FOREIGN KEY(job_id,attempt_id) REFERENCES job_attempt(job_id,id), UNIQUE(job_id,role)
);
CREATE TABLE selection_group (
 id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES project(id),
 analysis_run_id TEXT NOT NULL, group_kind TEXT NOT NULL CHECK(group_kind IN ('EXACT','SIMILAR')),
 created_at TEXT NOT NULL
);
CREATE TABLE selection_member (
 group_id TEXT NOT NULL REFERENCES selection_group(id), photo_id TEXT NOT NULL REFERENCES photo_asset(id),
 rank INTEGER NOT NULL CHECK(rank>0), score REAL,
 decision TEXT NOT NULL DEFAULT 'UNREVIEWED' CHECK(decision IN ('UNREVIEWED','KEEP','SKIP')),
 reasons_json TEXT NOT NULL CHECK(json_valid(reasons_json)),
 PRIMARY KEY(group_id,photo_id), UNIQUE(group_id,rank)
);
CREATE INDEX ix_selection_photo ON selection_member(photo_id);
CREATE TABLE export_batch (
 id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES project(id),
 options_json TEXT NOT NULL CHECK(json_valid(options_json)),
 idempotency_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
);
CREATE TABLE export_item (
 id TEXT PRIMARY KEY NOT NULL, batch_id TEXT NOT NULL REFERENCES export_batch(id),
 photo_id TEXT NOT NULL, revision_id TEXT NOT NULL,
 job_id TEXT NOT NULL UNIQUE REFERENCES job(id), output_name TEXT NOT NULL,
 FOREIGN KEY(photo_id,revision_id) REFERENCES edit_revision(photo_id,id),
 UNIQUE(batch_id,photo_id), UNIQUE(batch_id,output_name)
);
INSERT INTO schema_version VALUES(1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;


-- R2 adds culling history without rebuilding or deleting existing business tables.
-- Runner backs up v2, runs this transactionally, and checks integrity/foreign keys.
CREATE UNIQUE INDEX ix_job_photo_project_pair ON job(id,photo_id,project_id);
CREATE UNIQUE INDEX ix_analysis_photo_pair ON photo_analysis(id,photo_id);
CREATE TABLE culling_run (
 id TEXT PRIMARY KEY NOT NULL,
 project_id TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT,
 algorithm_version TEXT NOT NULL CHECK(algorithm_version='cpu-cull-v1'),
 idempotency_key TEXT NOT NULL UNIQUE CHECK(length(idempotency_key) BETWEEN 1 AND 200),
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
 version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0),
 created_at TEXT NOT NULL,
 UNIQUE(id,project_id)
);
CREATE INDEX ix_culling_project_created ON culling_run(project_id,created_at DESC,id DESC);
CREATE TABLE culling_run_item (
 run_id TEXT NOT NULL, project_id TEXT NOT NULL, photo_id TEXT NOT NULL,
 ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 19),
 job_id TEXT NOT NULL UNIQUE,
 analysis_id TEXT,
 decision TEXT NOT NULL DEFAULT 'UNREVIEWED' CHECK(decision IN ('KEEP','SKIP','UNREVIEWED')),
 PRIMARY KEY(run_id,photo_id), UNIQUE(run_id,ordinal),
 FOREIGN KEY(run_id,project_id) REFERENCES culling_run(id,project_id) ON DELETE RESTRICT,
 FOREIGN KEY(photo_id,project_id) REFERENCES photo_asset(id,project_id) ON DELETE RESTRICT,
 FOREIGN KEY(job_id,photo_id,project_id) REFERENCES job(id,photo_id,project_id) ON DELETE RESTRICT,
 FOREIGN KEY(analysis_id,photo_id) REFERENCES photo_analysis(id,photo_id) ON DELETE RESTRICT
);
CREATE INDEX ix_culling_item_photo ON culling_run_item(photo_id);
CREATE TRIGGER culling_analyze_insert BEFORE INSERT ON culling_run_item
 WHEN (SELECT type FROM job WHERE id=NEW.job_id)<>'ANALYZE'
 BEGIN SELECT RAISE(ABORT,'culling item requires ANALYZE job'); END;
CREATE TRIGGER culling_analyze_update BEFORE UPDATE OF job_id ON culling_run_item
 WHEN (SELECT type FROM job WHERE id=NEW.job_id)<>'ANALYZE'
 BEGIN SELECT RAISE(ABORT,'culling item requires ANALYZE job'); END;
INSERT INTO schema_version VALUES(3,strftime('%Y-%m-%dT%H:%M:%fZ','now'));

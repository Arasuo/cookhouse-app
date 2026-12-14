import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE cookhouse_projects (
    project_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    profile_json TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE cookhouse_objectives (
    objective_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES cookhouse_projects(project_id),
    idea TEXT NOT NULL, status TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    run_json TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX cookhouse_history ON cookhouse_objectives(project_id, created_at DESC)`;
  yield* sql`CREATE UNIQUE INDEX cookhouse_current ON cookhouse_objectives(project_id)
    WHERE status IN ('running','paused','blocked')`;
  yield* sql`CREATE TABLE cookhouse_receipts (
    project_id TEXT NOT NULL REFERENCES cookhouse_projects(project_id),
    request_id TEXT NOT NULL, digest TEXT NOT NULL, objective_id TEXT, revision INTEGER NOT NULL,
    PRIMARY KEY (project_id, request_id)
  )`;
  yield* sql`CREATE TABLE cookhouse_content (
    objective_id TEXT NOT NULL REFERENCES cookhouse_objectives(objective_id),
    content_id TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (objective_id, content_id)
  )`;
});

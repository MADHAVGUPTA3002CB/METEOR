import Database from 'better-sqlite3'

export type DB = Database.Database

// Data model from PLAN.md. Additive migrations only: add a step and bump user_version.
export function openDatabase(file: string): DB {
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  const current = db.pragma('user_version', { simple: true }) as number
  if (current < 1) {
    db.exec(`
      CREATE TABLE projects (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        color       TEXT NOT NULL DEFAULT '#3D6B8C',
        repo_path   TEXT,
        goal        TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE tasks (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title       TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued','running','waiting','done','failed','stopped')),
        note        TEXT,
        percent     INTEGER,
        session_id  TEXT,
        worktree    TEXT,
        branch      TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE decisions (
        id          TEXT PRIMARY KEY,
        task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        session_id  TEXT,
        question    TEXT NOT NULL,
        context     TEXT,
        options     TEXT NOT NULL,            -- JSON: [{label, tradeoff}]
        recommended INTEGER,                  -- index into options
        unblocks    TEXT,
        status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','decided','cancelled')),
        choice      INTEGER,
        decided_at  TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE events (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        raw         TEXT NOT NULL,            -- one stream-json line from claude -p
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX idx_tasks_project ON tasks(project_id);
      CREATE INDEX idx_decisions_open ON decisions(status);
      CREATE INDEX idx_events_task ON events(task_id);
    `)
    db.pragma('user_version = 1')
  }
  if (current < 2) {
    db.exec(`
      ALTER TABLE tasks ADD COLUMN prompt TEXT;                                   -- full request text
      ALTER TABLE decisions ADD COLUMN delivered INTEGER NOT NULL DEFAULT 0;      -- answer sent to the agent
    `)
    db.pragma('user_version = 2')
  }
  if (current < 3) {
    // Phase 6: the senior-engineer routine (plan, checks, review, handover).
    db.exec(`
      ALTER TABLE tasks ADD COLUMN stage TEXT;                                    -- work | checking | reviewing | fixing
      ALTER TABLE tasks ADD COLUMN risk TEXT;                                     -- low | medium | high
      ALTER TABLE tasks ADD COLUMN plan TEXT;                                     -- JSON from submit_plan
      ALTER TABLE tasks ADD COLUMN checks TEXT;                                   -- JSON: commands the app ran
      ALTER TABLE tasks ADD COLUMN review TEXT;                                   -- JSON from the reviewer
      ALTER TABLE tasks ADD COLUMN handover TEXT;                                 -- JSON from finish_task
      ALTER TABLE tasks ADD COLUMN fix_rounds INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN base_commit TEXT;                              -- where the task branch started
      ALTER TABLE decisions ADD COLUMN kind TEXT NOT NULL DEFAULT 'question';     -- question | plan
      ALTER TABLE decisions ADD COLUMN note TEXT;                                 -- the person's own words
    `)
    db.pragma('user_version = 3')
  }
  if (current < 4) {
    // Phase 8 and 9: shipping and per-project extensions.
    db.exec(`
      ALTER TABLE tasks ADD COLUMN shipped TEXT;                                  -- JSON: pushed branch, pull request, or kept local
      ALTER TABLE projects ADD COLUMN extensions TEXT;                            -- JSON: plugin ids on for this project
    `)
    db.pragma('user_version = 4')
  }
  db.pragma('busy_timeout = 5000')
  return db
}

export function tableCounts(db: DB): Record<string, number> {
  const out: Record<string, number> = {}
  for (const t of ['projects', 'tasks', 'decisions', 'events']) {
    out[t] = (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n
  }
  return out
}

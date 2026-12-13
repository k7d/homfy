// History recorder worker — owns history.db so writes and purges never block the server.

import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import type { RecorderMessage } from "./recorder.js";

const { dbPath, rawRetentionDays } = workerData as { dbPath: string; rawRetentionDays: number };

const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS series (
    id INTEGER PRIMARY KEY,
    plugin_id TEXT NOT NULL,
    object_id TEXT NOT NULL,
    property TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    UNIQUE (plugin_id, object_id, property)
  );
  -- A rowid table, not keyed by (series_id, ts): several changes can share a millisecond, and the
  -- rowid keeps them in the order they happened.
  CREATE TABLE IF NOT EXISTS raw (
    series_id INTEGER NOT NULL REFERENCES series (id),
    ts INTEGER NOT NULL,
    value
  );
  CREATE INDEX IF NOT EXISTS raw_series_ts ON raw (series_id, ts);
  CREATE INDEX IF NOT EXISTS raw_ts ON raw (ts);
`);

const upsertSeries = db.prepare(`
  INSERT INTO series (plugin_id, object_id, property, name, type) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (plugin_id, object_id, property) DO UPDATE SET name = excluded.name, type = excluded.type
  RETURNING id
`);
const insertRaw = db.prepare("INSERT INTO raw (series_id, ts, value) VALUES (?, ?, ?)");
const purgeBatch = db.prepare("DELETE FROM raw WHERE rowid IN (SELECT rowid FROM raw WHERE ts < ? LIMIT 5000)");

// Series are keyed by plugin, object and property, so renaming an object keeps its history.
const seriesCache = new Map<string, { id: number; name: string; type: string }>();

const record = (changes: Extract<RecorderMessage, { kind: "changes" }>["changes"]) => {
  db.exec("BEGIN");
  try {
    for (const c of changes) {
      const key = `${c.pluginId}\0${c.objectId}\0${c.property}`;
      let series = seriesCache.get(key);
      if (!series || series.name !== c.name || series.type !== c.type) {
        const row = upsertSeries.get(c.pluginId, c.objectId, c.property, c.name, c.type) as { id: number };
        series = { id: row.id, name: c.name, type: c.type };
        seriesCache.set(key, series);
      }
      insertRaw.run(series.id, c.ts, typeof c.value === "boolean" ? Number(c.value) : c.value);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    console.error(`History: failed to record ${changes.length} change(s): ${(err as Error).message}`);
  }
};

// Delete in small batches so a large backlog never holds the write lock for long.
const purge = () => {
  const cutoff = Date.now() - rawRetentionDays * 24 * 60 * 60 * 1000;
  while (Number(purgeBatch.run(cutoff).changes) === 5000);
};

purge();
const purgeTimer = setInterval(purge, 60 * 60 * 1000);

parentPort!.on("message", (msg: RecorderMessage) => {
  if (msg.kind === "changes") {
    record(msg.changes);
  } else {
    clearInterval(purgeTimer);
    db.close();
    parentPort!.close();
  }
});

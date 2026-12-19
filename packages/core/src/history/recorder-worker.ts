// History recorder worker — owns history.db so writes, rollups and queries never block the server.

import { DatabaseSync, type StatementSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { matchesFilter } from "../core/filter.js";
import type { PropertyStatistics } from "../core/types.js";
import { deletePluginHistory } from "./purge.js";
import type { HistoryQuery, HistorySeries, RecorderMessage, RecorderReply } from "./recorder.js";

const { dbPath, rawRetentionDays, fiveMinuteRetentionDays } = workerData as {
  dbPath: string;
  rawRetentionDays: number;
  fiveMinuteRetentionDays: number;
};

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
    statistics TEXT NOT NULL,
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

/** Add a column that databases created by an earlier version lack. Returns whether it was added. */
const addMissingColumn = (table: string, column: string, definition: string) => {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (columns.some((c) => c.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
};
if (addMissingColumn("series", "statistics", "TEXT NOT NULL DEFAULT 'measurement'")) {
  db.exec("UPDATE series SET statistics = 'none' WHERE type NOT IN ('integer', 'float', 'boolean')");
}

const upsertSeries = db.prepare(`
  INSERT INTO series (plugin_id, object_id, property, name, type, statistics) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT (plugin_id, object_id, property)
  DO UPDATE SET name = excluded.name, type = excluded.type, statistics = excluded.statistics
  RETURNING id
`);
const insertRaw = db.prepare("INSERT INTO raw (series_id, ts, value) VALUES (?, ?, ?)");
const purgeBatch = db.prepare("DELETE FROM raw WHERE rowid IN (SELECT rowid FROM raw WHERE ts < ? LIMIT 5000)");

// Series are keyed by plugin, object and property, so renaming an object keeps its history.
const seriesCache = new Map<string, { id: number; name: string; type: string; statistics: string }>();

const record = (changes: Extract<RecorderMessage, { kind: "changes" }>["changes"]) => {
  db.exec("BEGIN");
  try {
    for (const c of changes) {
      const key = `${c.pluginId}\0${c.objectId}\0${c.property}`;
      let series = seriesCache.get(key);
      if (!series || series.name !== c.name || series.type !== c.type || series.statistics !== c.statistics) {
        const row = upsertSeries.get(c.pluginId, c.objectId, c.property, c.name, c.type, c.statistics) as {
          id: number;
        };
        series = { id: row.id, name: c.name, type: c.type, statistics: c.statistics };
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

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// Leave a margin past each bucket's end for the recorder's 1-second batches to arrive.
const CLOSE_DELAY = 10_000;
// A total that falls by more than this fraction was reset; a smaller dip is meter jitter.
const RESET_DROP = 0.1;

const tiers = {
  "5m": { size: 5 * MINUTE, table: "stats_5m" },
  "1h": { size: 60 * MINUTE, table: "stats_1h" },
};
type Tier = keyof typeof tiers;

for (const { table } of Object.values(tiers)) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${table} (
      series_id INTEGER NOT NULL REFERENCES series (id),
      start INTEGER NOT NULL,
      mean REAL NOT NULL,
      min REAL NOT NULL,
      max REAL NOT NULL,
      last REAL,
      changes INTEGER NOT NULL,
      increase REAL,
      PRIMARY KEY (series_id, start)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS ${table}_start ON ${table} (start);
  `);
  addMissingColumn(table, "increase", "REAL");
}
// How far each tier has been rolled up: the end of its last closed bucket.
db.exec("CREATE TABLE IF NOT EXISTS rollup_state (tier TEXT PRIMARY KEY, until INTEGER NOT NULL)");

type SeriesRow = {
  id: number;
  plugin_id: string;
  object_id: string;
  property: string;
  name: string;
  type: string;
  statistics: PropertyStatistics;
};
type Row = { ts: number; value: number | string | null };
type Bucket = { start: number; mean: number; min: number; max: number; increase: number | null };

const allSeries = db.prepare("SELECT id, plugin_id, object_id, property, name, type, statistics FROM series");
const pointsInRange = db.prepare(
  "SELECT ts, value FROM raw WHERE series_id = ? AND ts >= ? AND ts <= ? ORDER BY ts DESC, rowid DESC LIMIT ?",
);
const pointBefore = db.prepare(
  "SELECT ts, value FROM raw WHERE series_id = ? AND ts < ? ORDER BY ts DESC, rowid DESC LIMIT 1",
);
const knownValueBefore = db.prepare(
  "SELECT value FROM raw WHERE series_id = ? AND ts < ? AND value IS NOT NULL ORDER BY ts DESC, rowid DESC LIMIT 1",
);
const pointsBetween = db.prepare(
  "SELECT ts, value FROM raw WHERE series_id = ? AND ts >= ? AND ts < ? ORDER BY ts, rowid",
);
const earliestRaw = db.prepare("SELECT min(ts) AS ts FROM raw");
const getRollupState = db.prepare("SELECT until FROM rollup_state WHERE tier = ?");
const setRollupState = db.prepare("INSERT OR REPLACE INTO rollup_state (tier, until) VALUES (?, ?)");
const tierStatements = Object.fromEntries(
  Object.entries(tiers).map(([tier, { table }]) => [
    tier,
    {
      insert: db.prepare(
        `INSERT OR REPLACE INTO ${table} (series_id, start, mean, min, max, last, changes, increase)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      inRange: db.prepare(
        `SELECT start, mean, min, max, increase FROM ${table} WHERE series_id = ? AND start >= ? AND start <= ? ORDER BY start DESC LIMIT ?`,
      ),
      purge: db.prepare(`DELETE FROM ${table} WHERE start < ?`),
    },
  ]),
) as Record<Tier, { insert: StatementSync; inRange: StatementSync; purge: StatementSync }>;

/**
 * Roll raw changes in [from, to) into buckets. A value holds until the next change, so each bucket's
 * mean weights values by how long they held, starting from the value carried in from earlier. Totals
 * also sum their increase, measured against the last known reading, so a disconnect (null) between two
 * readings loses nothing.
 */
const rollupWindow = (tier: Tier, from: number, to: number) => {
  const { size } = tiers[tier];
  const { insert } = tierStatements[tier];
  for (const s of allSeries.all() as SeriesRow[]) {
    if (s.statistics === "none") continue;
    const total = s.statistics === "total";
    const rows = pointsBetween.all(s.id, from, to) as Row[];
    let value = ((pointBefore.get(s.id, from) as Row | undefined)?.value ?? null) as number | null;
    let counter = total
      ? (((knownValueBefore.get(s.id, from) as Row | undefined)?.value ?? null) as number | null)
      : null;
    let i = 0;
    for (let start = from; start < to; start += size) {
      const end = start + size;
      let t = start;
      let weighted = 0;
      let duration = 0;
      let min = Infinity;
      let max = -Infinity;
      let changes = 0;
      let increase = 0;
      // Only values that held for some time count, so one replaced right at the bucket start doesn't.
      const hold = (until: number) => {
        if (value !== null && until > t) {
          weighted += value * (until - t);
          duration += until - t;
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
        t = until;
      };
      for (; i < rows.length && rows[i].ts < end; i++) {
        hold(rows[i].ts);
        const next = rows[i].value as number | null;
        // Startup snapshots repeat the current value; only real changes count.
        if (next !== value) changes++;
        value = next;
        if (!total || next === null) continue;
        if (counter === null || next >= counter) {
          increase += counter === null ? 0 : next - counter;
          counter = next;
        } else if (next < counter * (1 - RESET_DROP)) {
          // The counter restarted from zero, so everything it counted since is new.
          increase += next;
          counter = next;
        }
      }
      hold(end);
      // Skip buckets before the series started, or where its value was unknown throughout.
      if (duration > 0) {
        insert.run(s.id, start, weighted / duration, min, max, value, changes, total ? increase : null);
      }
    }
  }
};

const rollup = (tier: Tier) => {
  const { size } = tiers[tier];
  const closedUntil = Math.floor((Date.now() - CLOSE_DELAY) / size) * size;
  const state = getRollupState.get(tier) as { until: number } | undefined;
  const earliest = (earliestRaw.get() as { ts: number | null }).ts;
  let from = state?.until ?? (earliest === null ? undefined : Math.floor(earliest / size) * size);
  if (from === undefined) return;
  // A day per transaction, so a long backlog never holds the write lock for long.
  while (from < closedUntil) {
    const to = Math.min(closedUntil, from + DAY);
    db.exec("BEGIN");
    try {
      rollupWindow(tier, from, to);
      setRollupState.run(tier, to);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      console.error(`History: failed to roll up ${tier} buckets: ${(err as Error).message}`);
      return;
    }
    from = to;
  }
};

const toSeries = (
  s: SeriesRow,
  objectName: string,
  resolution: HistorySeries["resolution"],
  points: HistorySeries["points"],
  truncated: boolean,
): HistorySeries => ({
  pluginId: s.plugin_id,
  objectId: s.object_id,
  objectName,
  property: s.property,
  type: s.type,
  statistics: s.statistics,
  resolution,
  points,
  truncated,
});

const readRaw = (s: SeriesRow, objectName: string, { from, to, limit }: HistoryQuery): HistorySeries => {
  const rows = (pointsInRange.all(s.id, from, to, limit + 1) as Row[]).toReversed();
  const truncated = rows.length > limit;
  if (truncated) rows.shift();
  // Without truncation, lead with the latest earlier change: it is the value at the start of the range.
  const before = truncated ? undefined : (pointBefore.get(s.id, from) as Row | undefined);
  if (before) rows.unshift(before);
  const points = rows.map((r): [string, boolean | number | string | null] => [
    new Date(r.ts).toISOString(),
    s.type === "boolean" && r.value !== null ? r.value === 1 : r.value,
  ]);
  return toSeries(s, objectName, "raw", points, truncated);
};

const readBuckets = (s: SeriesRow, objectName: string, tier: Tier, { from, to, limit }: HistoryQuery) => {
  const { size } = tiers[tier];
  // Include the bucket that contains `from`.
  const rows = (
    tierStatements[tier].inRange.all(s.id, Math.floor(from / size) * size, to, limit + 1) as Bucket[]
  ).toReversed();
  const truncated = rows.length > limit;
  if (truncated) rows.shift();
  const points = rows.map((b): HistorySeries["points"][number] =>
    s.statistics === "total"
      ? [new Date(b.start).toISOString(), b.increase]
      : [new Date(b.start).toISOString(), b.mean, b.min, b.max],
  );
  return toSeries(s, objectName, tier, points, truncated);
};

const query = (q: HistoryQuery, names: Record<string, string>): HistorySeries[] => {
  const matched: Array<[SeriesRow, string]> = [];
  for (const s of allSeries.all() as SeriesRow[]) {
    const objectName = names[`${s.plugin_id}\0${s.object_id}`] ?? s.name;
    if (!q.filter || matchesFilter(`${objectName}.${s.property}`, q.filter)) matched.push([s, objectName]);
  }

  // Series without rollups (strings, colors, and properties marked "none") always come back raw.
  const read = (tier: "raw" | Tier) =>
    matched.map(([s, name]) =>
      tier === "raw" || s.statistics === "none" ? readRaw(s, name, q) : readBuckets(s, name, tier, q),
    );

  let result: HistorySeries[];
  if (q.resolution !== "auto") {
    result = read(q.resolution);
  } else {
    // The finest tier that still holds the whole range and fits within the limit.
    const now = Date.now();
    const raw = read("raw");
    const rawFits = q.from >= now - rawRetentionDays * DAY && !raw.some((s) => s.truncated && s.statistics !== "none");
    const fiveMinuteFits =
      q.from >= now - fiveMinuteRetentionDays * DAY && (q.to - q.from) / tiers["5m"].size <= q.limit;
    result = rawFits ? raw : read(fiveMinuteFits ? "5m" : "1h");
  }
  return result
    .filter((s) => s.points.length > 0)
    .toSorted((a, b) => `${a.objectName}.${a.property}`.localeCompare(`${b.objectName}.${b.property}`));
};

// Close finished buckets, then delete expired rows. Raw rows go in small batches so a large backlog
// never holds the write lock for long.
const maintain = () => {
  rollup("5m");
  rollup("1h");
  const now = Date.now();
  while (Number(purgeBatch.run(now - rawRetentionDays * DAY).changes) === 5000);
  tierStatements["5m"].purge.run(now - fiveMinuteRetentionDays * DAY);
};

maintain();
const maintenanceTimer = setInterval(maintain, 5 * MINUTE);

parentPort!.on("message", (msg: RecorderMessage) => {
  if (msg.kind === "changes") {
    record(msg.changes);
  } else if (msg.kind === "query") {
    let reply: RecorderReply;
    try {
      reply = { id: msg.id, series: query(msg.query, msg.names) };
    } catch (err) {
      reply = { id: msg.id, error: (err as Error).message };
    }
    parentPort!.postMessage(reply);
  } else if (msg.kind === "purge") {
    let reply: RecorderReply;
    try {
      deletePluginHistory(db, msg.pluginId);
      for (const key of seriesCache.keys()) if (key.startsWith(`${msg.pluginId}\0`)) seriesCache.delete(key);
      reply = { id: msg.id, series: [] };
    } catch (err) {
      reply = { id: msg.id, error: (err as Error).message };
    }
    parentPort!.postMessage(reply);
  } else {
    clearInterval(maintenanceTimer);
    db.close();
    parentPort!.close();
  }
});

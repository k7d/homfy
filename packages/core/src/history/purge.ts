import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

/** Delete every series a plugin recorded, with its raw changes and buckets. */
export const deletePluginHistory = (db: DatabaseSync, pluginId: string) => {
  const ids = "SELECT id FROM series WHERE plugin_id = ?";
  db.exec("BEGIN");
  try {
    for (const table of ["raw", "stats_5m", "stats_1h"]) {
      db.prepare(`DELETE FROM ${table} WHERE series_id IN (${ids})`).run(pluginId);
    }
    db.prepare("DELETE FROM series WHERE plugin_id = ?").run(pluginId);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
};

/** Delete a plugin's history from a database no recorder has open, such as when the server isn't running. */
export const purgeHistoryFile = (dbPath: string, pluginId: string) => {
  if (!existsSync(dbPath)) return;
  // Node 22 warns that SQLite is experimental when it loads, so the CLI and server load it only to purge.
  const db = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    deletePluginHistory(db, pluginId);
  } finally {
    db.close();
  }
};

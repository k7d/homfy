import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { readDesktopSession } from "../../core/src/core/settings.ts";
import { migrateProfile, profilePath, saveSession } from "../src/storage.ts";

const origin = "https://homfy.lan";
const fixture = (t: TestContext) => {
  const home = mkdtempSync(join(tmpdir(), "homfy-profile-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, "app");
  mkdirSync(root);
  return { home, root };
};

test("migrates persistent profile data once and isolates other ports", (t) => {
  const { home, root } = fixture(t);
  const legacy = join(home, "old");
  mkdirSync(legacy);
  for (const name of ["Cookies", "SingletonLock", "shell.json", "Cache"]) writeFileSync(join(legacy, name), "old");
  migrateProfile(root, legacy, origin);
  const profile = profilePath(root, origin);
  assert.equal(readFileSync(join(profile, "Cookies"), "utf8"), "old");
  for (const name of ["SingletonLock", "shell.json", "Cache"]) assert.equal(existsSync(join(profile, name)), false);
  writeFileSync(join(profile, "Cookies"), "new");
  migrateProfile(root, legacy, origin);
  assert.equal(readFileSync(join(profile, "Cookies"), "utf8"), "new");
  assert.equal(existsSync(profilePath(root, origin + ":7331")), false);
});

test("CLI accepts only an unexpired desktop session for the exact origin", async (t) => {
  const { home, root } = fixture(t);
  const path = join(root, "session.json");
  assert.equal(await readDesktopSession(home, origin), undefined);
  saveSession(root, origin, { value: "example_session", expirationDate: Date.now() / 1000 + 60 });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(await readDesktopSession(home, origin), "example_session");
  for (const other of ["http://homfy.lan", origin + ":7331", "https://other.lan"])
    assert.equal(await readDesktopSession(home, other), undefined);
  writeFileSync(path, JSON.stringify({ origin, session: "expired", expiresAt: Date.now() - 1 }));
  assert.equal(await readDesktopSession(home, origin), undefined);
  saveSession(root, origin);
  assert.equal(existsSync(path), false);
});

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig, saveConfig } from "../src/config.ts";

const fixture = (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), "homfy-app-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "settings.json");
  const read = () => JSON.parse(readFileSync(path, "utf8"));
  const write = (value: unknown) => writeFileSync(path, JSON.stringify(value));
  writeFileSync(
    join(dir, "shell.json"),
    JSON.stringify({
      mode: "remote",
      remoteUrl: "http://homfy.lan:7331",
      configured: true,
      display: "dock",
      openAtLogin: true,
    }),
  );
  return { dir, path, read, write };
};

test("imports desktop settings once, then follows CLI changes without exposing the token", (t) => {
  const { dir, path, read, write } = fixture(t);
  write({ server: { port: 7332 }, other: true });
  const initial = loadConfig(dir, dir);
  assert.deepEqual(read(), {
    server: { port: 7332 },
    other: true,
    client: { host: "homfy.lan", port: 7331 },
    app: { display: "dock", openAtLogin: true, home: "", configured: true },
  });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const client = { host: "other.lan", port: 8080, token: "secret" };
  write({ ...read(), client });
  saveConfig(dir, { ...initial, openAtLogin: false }, false);
  assert.deepEqual(read().client, client);
  assert.deepEqual(loadConfig(dir, dir), { ...initial, openAtLogin: false, remoteUrl: "http://other.lan:8080" });
});

test("an existing CLI endpoint wins migration; switching servers drops the previous token", (t) => {
  const { dir, read, write } = fixture(t);
  const client = { host: "example.com", port: 443, https: true, token: "secret" };
  write({ client });
  const config = loadConfig(dir, dir);
  assert.equal(config.remoteUrl, "https://example.com");
  assert.deepEqual(read().client, client);
  saveConfig(dir, { ...config, remoteUrl: "https://[::1]:8443" }, true);
  assert.deepEqual(read().client, { host: "::1", port: 8443, https: true });
  assert.equal(loadConfig(dir, dir).remoteUrl, "https://[::1]:8443");
  saveConfig(dir, { ...config, mode: "local" }, true);
  assert.equal(read().client, undefined);
  assert.equal(loadConfig(dir, dir).mode, "local");
});

test("invalid shared settings are never overwritten by migration", (t) => {
  const { dir, path } = fixture(t);
  writeFileSync(path, "{");
  assert.throws(() => loadConfig(dir, dir));
  assert.equal(readFileSync(path, "utf8"), "{");
});

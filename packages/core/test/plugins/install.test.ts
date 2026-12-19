import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { install, parseSource, uninstall, update } from "../../src/plugins/install.js";

// ── parseSource ─────────────────────────────────────────────

describe("parseSource", () => {
  it("parses plain npm package name", () => {
    const result = parseSource("@homfy/shelly");
    expect(result).toEqual({
      type: "npm",
      spec: "@homfy/shelly",
      name: "@homfy/shelly",
      id: "shelly",
    });
  });

  it("parses npm package with version", () => {
    const result = parseSource("@homfy/shelly@^1.0.0");
    expect(result).toEqual({
      type: "npm",
      spec: "@homfy/shelly@^1.0.0",
      name: "@homfy/shelly",
      id: "shelly",
    });
  });

  it("parses npm: prefixed source", () => {
    const result = parseSource("npm:@homfy/shelly@2.0.0");
    expect(result).toEqual({
      type: "npm",
      spec: "@homfy/shelly@2.0.0",
      name: "@homfy/shelly",
      id: "shelly",
    });
  });

  it("parses unscoped npm package", () => {
    const result = parseSource("homfy-plugin-foo");
    expect(result).toEqual({
      type: "npm",
      spec: "homfy-plugin-foo",
      name: "homfy-plugin-foo",
      id: "plugin-foo",
    });
  });

  it("drops a homfy prefix from the default plugin name", () => {
    expect(parseSource("homfy_hue").id).toBe("hue");
    expect(parseSource("homfyhue").id).toBe("hue");
    expect(parseSource("@someone/homfy-hue@1.0.0").id).toBe("hue");
    expect(parseSource("github.com/user/homfy_shelly@main").id).toBe("shelly");
    expect(parseSource("homfy").id).toBe("homfy");
    expect(parseSource("homfy-").id).toBe("homfy-");
    expect(parseSource("myhomfy-hue").id).toBe("myhomfy-hue");
  });

  it("parses https git URL", () => {
    const result = parseSource("https://github.com/user/homfy-plugin-bar.git");
    expect(result).toEqual({
      type: "git",
      repo: "https://github.com/user/homfy-plugin-bar.git",
      ref: undefined,
      id: "plugin-bar",
    });
  });

  it("parses https git URL with ref", () => {
    const result = parseSource("https://github.com/user/repo@v1.0.0");
    expect(result).toEqual({
      type: "git",
      repo: "https://github.com/user/repo",
      ref: "v1.0.0",
      id: "repo",
    });
  });

  it("parses git: prefixed shorthand", () => {
    const result = parseSource("git:github.com/user/my-plugin");
    expect(result).toEqual({
      type: "git",
      repo: "https://github.com/user/my-plugin",
      ref: undefined,
      id: "my-plugin",
    });
  });

  it("parses domain/user/repo shorthand as git", () => {
    const result = parseSource("github.com/user/my-plugin");
    expect(result).toEqual({
      type: "git",
      repo: "https://github.com/user/my-plugin",
      ref: undefined,
      id: "my-plugin",
    });
  });

  it("parses SSH git URL", () => {
    const result = parseSource("git@github.com:user/repo.git");
    expect(result).toEqual({
      type: "git",
      repo: "git@github.com:user/repo.git",
      ref: undefined,
      id: "repo",
    });
  });

  it("parses git: prefix with SSH URL", () => {
    const result = parseSource("git:git@github.com:user/repo");
    expect(result).toEqual({
      type: "git",
      repo: "git@github.com:user/repo",
      ref: undefined,
      id: "repo",
    });
  });

  it("parses shorthand with ref", () => {
    const result = parseSource("github.com/user/repo@main");
    expect(result).toEqual({
      type: "git",
      repo: "https://github.com/user/repo",
      ref: "main",
      id: "repo",
    });
  });
});

// ── install / uninstall / update (filesystem tests) ─────────

describe("install", () => {
  let tempDir: string;
  let pluginDir: string;

  beforeEach(() => {
    tempDir = join(tmpdir(), `homfy-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    pluginDir = join(tempDir, "plugins");
    mkdirSync(pluginDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("errors if plugin directory already exists without --force", async () => {
    const targetDir = join(pluginDir, "shelly");
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(join(targetDir, "index.ts"), "// existing");

    await expect(install(pluginDir, "@homfy/shelly")).rejects.toThrow(/already exists/);
  });

  it("uninstall removes plugin directory", async () => {
    const targetDir = join(pluginDir, "my-plugin");
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(join(targetDir, "index.ts"), "// test");

    await uninstall(pluginDir, "my-plugin");
    expect(existsSync(targetDir)).toBe(false);
  });

  it("uninstall errors for non-existent plugin", async () => {
    await expect(uninstall(pluginDir, "nonexistent")).rejects.toThrow(/not found/);
  });

  it("uninstall keeps config unless purging, which also cleans up after an earlier uninstall", async () => {
    const configDir = join(tempDir, "config", "my-plugin");
    const otherConfig = join(tempDir, "config", "my-plugin-2", "device.json");
    mkdirSync(join(pluginDir, "my-plugin"), { recursive: true });
    mkdirSync(dirname(otherConfig), { recursive: true });
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "device.json"), "{}");
    writeFileSync(otherConfig, "{}");

    await uninstall(pluginDir, "my-plugin");
    expect(existsSync(configDir)).toBe(true);

    await uninstall(pluginDir, "my-plugin", { purge: true });
    expect(existsSync(configDir)).toBe(false);
    expect(existsSync(otherConfig)).toBe(true);
    await expect(uninstall(pluginDir, "..", { purge: true })).rejects.toThrow(/Invalid plugin name/);
  });

  it("update errors for plugin without source metadata", async () => {
    const targetDir = join(pluginDir, "manual-plugin");
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(join(targetDir, "index.ts"), "// manual");

    await expect(update(pluginDir, "manual-plugin")).rejects.toThrow(/no source metadata/i);
  });

  it("update errors for non-existent plugin", async () => {
    await expect(update(pluginDir, "nonexistent")).rejects.toThrow(/not found/);
  });
});

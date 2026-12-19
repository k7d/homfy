import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

// ── Types ───────────────────────────────────────────────────

interface NpmSource {
  type: "npm";
  /** Full npm spec, e.g. "@homfy/shelly" or "@homfy/shelly@^1.0.0" */
  spec: string;
  /** Package name without version, e.g. "@homfy/shelly" */
  name: string;
  /** Plugin ID for the plugins directory, e.g. "shelly" */
  id: string;
}

interface GitSource {
  type: "git";
  /** Clone URL */
  repo: string;
  /** Git ref (branch/tag/commit) */
  ref?: string;
  /** Plugin ID for the plugins directory */
  id: string;
}

type ParsedSource = NpmSource | GitSource;

interface SourceMetadata {
  type: "npm" | "git";
  source: string;
  installedAt: string;
}

// ── Source parsing ──────────────────────────────────────────

export function parseSource(source: string): ParsedSource {
  // Explicit npm: prefix
  if (source.startsWith("npm:")) {
    return parseNpmSpec(source.slice(4).trim());
  }

  // Explicit git: prefix
  if (source.startsWith("git:")) {
    return parseGitUrl(source.slice(4).trim());
  }

  // Full git URLs (https, ssh, git protocol)
  if (
    source.startsWith("https://") ||
    source.startsWith("http://") ||
    source.startsWith("git@") ||
    source.startsWith("ssh://")
  ) {
    return parseGitUrl(source);
  }

  // Shorthand: github.com/user/repo, gitlab.com/user/repo, etc.
  const firstSlash = source.indexOf("/");
  if (firstSlash > 0) {
    const host = source.slice(0, firstSlash);
    if (host.includes(".") && !host.startsWith("@")) {
      return parseGitUrl(`https://${source}`);
    }
  }

  // Default: npm package
  return parseNpmSpec(source);
}

function parseNpmSpec(spec: string): NpmSource {
  const match = spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/);
  const name = match?.[1] ?? spec;
  const id = npmNameToId(name);
  return { type: "npm", spec, name, id };
}

function npmNameToId(name: string): string {
  // @homfy/shelly → shelly, @scope/pkg → pkg, pkg → pkg
  if (name.startsWith("@") && name.includes("/")) {
    return stripHomfyPrefix(name.split("/")[1] ?? name);
  }
  return stripHomfyPrefix(name);
}

/** homfy-hue, homfy_hue and homfyhue → hue; a bare "homfy" stays as is. */
function stripHomfyPrefix(name: string): string {
  return name.match(/^homfy[-_]?([^-_].*)$/i)?.[1] ?? name;
}

function parseGitUrl(url: string): GitSource {
  let repo = url;
  let ref: string | undefined;

  // For non-SSH URLs, check for @ref suffix
  if (!url.startsWith("git@")) {
    const protocolEnd = url.indexOf("://");
    const searchFrom = protocolEnd >= 0 ? protocolEnd + 3 : 0;
    const atIdx = url.lastIndexOf("@");
    if (atIdx > searchFrom) {
      repo = url.slice(0, atIdx);
      ref = url.slice(atIdx + 1);
    }
  }

  // Add https:// if no protocol present (shorthand like github.com/user/repo)
  if (!repo.startsWith("git@") && !repo.includes("://")) {
    repo = `https://${repo}`;
  }

  const id = gitUrlToId(repo);
  return { type: "git", repo, ref, id };
}

function gitUrlToId(url: string): string {
  const clean = url.replace(/\.git$/, "").replace(/\/$/, "");
  const parts = clean.split("/");
  return stripHomfyPrefix(parts[parts.length - 1] ?? "plugin");
}

// ── Shell helpers ───────────────────────────────────────────

/**
 * Git and ssh ask for passwords and host keys on the terminal, which would stall the server forever on a
 * private or unknown repository. Make them fail instead, for npm's git dependencies too.
 */
const NO_PROMPTS = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
};

/** Run a command, keeping its output for the error when it fails, since the server has no terminal to show it on. */
function runCommand(command: string, args: string[], options?: { cwd?: string }): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options?.cwd,
      env: { ...process.env, ...NO_PROMPTS },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const collect = (chunk: Buffer) => (output = (output + chunk.toString()).slice(-4000));
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (err) => reject(new Error(`Failed to run ${command}: ${err.message}`)));
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited with code ${code}\n${output.trim()}`));
    });
  });
}

/** Plugin names become directory names, so they must not reach outside the plugins directory. */
function checkPluginName(name: string): void {
  if (!/^[\w.-]+$/.test(name) || name === "." || name === "..") {
    throw new Error(`Invalid plugin name: "${name}"`);
  }
}

// ── Source metadata ─────────────────────────────────────────

const SOURCE_FILE = ".homfy-source.json";

function writeSourceMetadata(dir: string, meta: SourceMetadata): void {
  writeFileSync(join(dir, SOURCE_FILE), JSON.stringify(meta, null, 2) + "\n");
}

function readSourceMetadata(dir: string): SourceMetadata | null {
  try {
    return JSON.parse(readFileSync(join(dir, SOURCE_FILE), "utf-8"));
  } catch {
    return null;
  }
}

// ── Install ─────────────────────────────────────────────────

export interface InstallOptions {
  force?: boolean;
  name?: string;
}

export interface InstalledPlugin {
  id: string;
  source: string;
  type: "npm" | "git";
  path: string;
}

export async function install(pluginDir: string, source: string, opts: InstallOptions = {}): Promise<InstalledPlugin> {
  const parsed = parseSource(source);
  const id = opts.name ?? parsed.id;
  checkPluginName(id);
  const targetDir = join(pluginDir, id);

  if (existsSync(targetDir)) {
    if (!opts.force) {
      throw new Error(`Plugin "${id}" already exists at ${targetDir}. Use --force to overwrite.`);
    }
    rmSync(targetDir, { recursive: true, force: true });
  }

  mkdirSync(pluginDir, { recursive: true });

  try {
    if (parsed.type === "npm") {
      await installNpm(targetDir, parsed);
    } else {
      await installGit(targetDir, parsed);
    }
  } catch (err) {
    // Clean up on failure
    rmSync(targetDir, { recursive: true, force: true });
    throw err;
  }

  return { id, source, type: parsed.type, path: targetDir };
}

async function installNpm(targetDir: string, source: NpmSource): Promise<void> {
  mkdirSync(targetDir, { recursive: true });

  // Parse version from spec
  const match = source.spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/);
  const pkgName = match?.[1] ?? source.spec;
  const version = match?.[2] ?? "*";

  // Create wrapper package.json with the plugin as a dependency
  const pkgJson = {
    private: true,
    type: "module",
    dependencies: {
      [pkgName]: version,
    },
  };
  writeFileSync(join(targetDir, "package.json"), JSON.stringify(pkgJson, null, 2) + "\n");

  // Install dependencies
  await runCommand("npm", ["install"], { cwd: targetDir });

  // Create re-export wrapper so the plugin manager can discover and load it
  writeFileSync(join(targetDir, "index.ts"), `export { default } from "${source.name}";\n`);

  writeSourceMetadata(targetDir, {
    type: "npm",
    source: source.spec,
    installedAt: new Date().toISOString(),
  });
}

async function installGit(targetDir: string, source: GitSource): Promise<void> {
  // Clone repository
  await runCommand("git", ["clone", source.repo, targetDir]);

  // Checkout specific ref if provided
  if (source.ref) {
    await runCommand("git", ["checkout", source.ref], { cwd: targetDir });
  }

  // Install dependencies if package.json exists
  if (existsSync(join(targetDir, "package.json"))) {
    await runCommand("npm", ["install"], { cwd: targetDir });
  }

  writeSourceMetadata(targetDir, {
    type: "git",
    source: source.repo + (source.ref ? `@${source.ref}` : ""),
    installedAt: new Date().toISOString(),
  });
}

// ── Uninstall ───────────────────────────────────────────────

export interface UninstallOptions {
  /**
   * Also delete the plugin's config and cached devices in `config/<name>` next to the plugins directory,
   * and succeed when the plugin's files are already gone, so data left by an earlier uninstall can go too.
   */
  purge?: boolean;
}

export async function uninstall(pluginDir: string, name: string, opts: UninstallOptions = {}): Promise<void> {
  checkPluginName(name);
  const targetDir = join(pluginDir, name);

  if (!existsSync(targetDir) && !opts.purge) {
    throw new Error(`Plugin "${name}" not found in ${pluginDir}`);
  }

  rmSync(targetDir, { recursive: true, force: true });
  if (opts.purge) rmSync(join(dirname(pluginDir), "config", name), { recursive: true, force: true });
}

// ── Update ──────────────────────────────────────────────────

export interface UpdateResult {
  updated: string[];
  failed: Array<{ name: string; error: string }>;
}

/** Update one plugin, which throws on failure, or every plugin installed with `install`. */
export async function update(pluginDir: string, name?: string): Promise<UpdateResult> {
  if (name) {
    await updateOne(pluginDir, name);
    return { updated: [name], failed: [] };
  }

  const result: UpdateResult = { updated: [], failed: [] };
  for (const entry of await listPluginDirs(pluginDir)) {
    if (!readSourceMetadata(join(pluginDir, entry))) continue;
    try {
      await updateOne(pluginDir, entry);
      result.updated.push(entry);
    } catch (err) {
      result.failed.push({ name: entry, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

async function updateOne(pluginDir: string, name: string): Promise<void> {
  checkPluginName(name);
  const targetDir = join(pluginDir, name);
  if (!existsSync(targetDir)) {
    throw new Error(`Plugin "${name}" not found in ${pluginDir}`);
  }

  const meta = readSourceMetadata(targetDir);
  if (!meta) {
    throw new Error(`Plugin "${name}" has no source metadata (not installed via homfy install)`);
  }

  if (meta.type === "npm") {
    await runCommand("npm", ["update"], { cwd: targetDir });
    meta.installedAt = new Date().toISOString();
    writeSourceMetadata(targetDir, meta);
  } else if (meta.type === "git") {
    await runCommand("git", ["pull"], { cwd: targetDir });
    if (existsSync(join(targetDir, "package.json"))) {
      await runCommand("npm", ["install"], { cwd: targetDir });
    }
    meta.installedAt = new Date().toISOString();
    writeSourceMetadata(targetDir, meta);
  }
}

async function listPluginDirs(pluginDir: string): Promise<string[]> {
  if (!existsSync(pluginDir)) return [];
  try {
    const entries = await readdir(pluginDir);
    const dirs: string[] = [];
    for (const entry of entries) {
      const s = await stat(join(pluginDir, entry));
      if (s.isDirectory()) dirs.push(entry);
    }
    return dirs;
  } catch {
    return [];
  }
}

import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Cookies are host-scoped, but two Homfy servers on different ports must not share a login.
export const profilePath = (root: string, origin: string) =>
  join(root, "profiles", createHash("sha256").update(origin).digest("hex"));

/** Import persistent Chromium data once. Don't copy caches, live locks or the old settings file. */
export const migrateProfile = (root: string, legacy: string, origin: string) => {
  const profiles = join(root, "profiles");
  if (existsSync(profiles)) return;
  const staging = join(root, `import-${randomUUID()}`);
  mkdirSync(staging, { mode: 0o700 });
  try {
    if (origin && existsSync(legacy)) {
      const target = profilePath(staging, origin);
      mkdirSync(target, { recursive: true, mode: 0o700 });
      for (const name of ["Cookies", "Cookies-journal", "Network", "Local Storage", "IndexedDB", "Session Storage"]) {
        const source = join(legacy, name);
        if (existsSync(source)) cpSync(source, join(target, name), { recursive: true });
      }
    } else mkdirSync(join(staging, "profiles"));
    renameSync(join(staging, "profiles"), profiles);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
};

/** The CLI needs only the current server's Homfy session, never the whole Chromium profile. */
export const saveSession = (root: string, origin: string, cookie?: { value: string; expirationDate?: number }) => {
  const path = join(root, "session.json");
  if (!cookie?.expirationDate || cookie.expirationDate <= Date.now() / 1000) {
    rmSync(path, { force: true });
    return;
  }
  const tmp = `${path}.${randomUUID()}`;
  writeFileSync(tmp, JSON.stringify({ origin, session: cookie.value, expiresAt: cookie.expirationDate * 1000 }), {
    mode: 0o600,
    flag: "wx",
  });
  renameSync(tmp, path);
};

// User profiles and login sessions, stored as JSON files in the Homfy home directory.
//
// The CLI edits users.json directly, even while the server runs; the server reloads it when it
// changes. Only the server writes sessions.json.

import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

export type Role = "admin" | "member";

export interface ApiToken {
  id: string;
  /** What the token is for, such as the machine it is used on. */
  name: string;
  /** SHA-256 of the token; the token itself is only shown once, when created. */
  hash: string;
  createdAt: string;
}

export interface User {
  name: string;
  role: Role;
  /** scrypt:<N>:<r>:<p>:<salt>:<hash>, base64 salt and hash. */
  passwordHash: string;
  createdAt: string;
  tokens?: ApiToken[];
}

export interface SessionUser {
  name: string;
  role: Role;
}

interface Session {
  /** SHA-256 of the session token; the token itself is only ever in the cookie. */
  tokenHash: string;
  name: string;
  /** Fingerprint of the password hash at login, so a password change ends existing sessions. */
  credential: string;
  expiresAt: number;
}

const SESSION_DAYS = 30;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,32}$/;
export const MIN_PASSWORD_LENGTH = 8;

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;

const sha256 = (value: string) => createHash("sha256").update(value).digest("base64url");

export const hashPassword = async (password: string): Promise<string> => {
  const salt = randomBytes(16);
  const { N, r, p, keylen } = SCRYPT;
  const hash = await scryptAsync(password, salt, keylen, { N, r, p });
  return `scrypt:${N}:${r}:${p}:${salt.toString("base64")}:${hash.toString("base64")}`;
};

const verifyPassword = async (password: string, stored: string): Promise<boolean> => {
  const [scheme, N, r, p, salt, hash] = stored.split(":");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await scryptAsync(password, Buffer.from(salt, "base64"), expected.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p),
  });
  return timingSafeEqual(actual, expected);
};

// Compared against when the user doesn't exist, so a login takes as long either way.
const DUMMY_HASH = `scrypt:${SCRYPT.N}:${SCRYPT.r}:${SCRYPT.p}:${Buffer.alloc(16).toString("base64")}:${Buffer.alloc(64).toString("base64")}`;

/** Write through a temporary file so a crash never leaves a half-written file. */
const writeJson = (path: string, data: unknown) => {
  writeFileSync(`${path}.tmp`, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
};

// ── User file (shared by the CLI and the server) ─────────────

export const usersPath = (baseDir: string) => join(baseDir, "users.json");

export const readUsers = (baseDir: string): User[] => {
  const path = usersPath(baseDir);
  if (!existsSync(path)) return [];
  return (JSON.parse(readFileSync(path, "utf-8")) as { users: User[] }).users;
};

const writeUsers = (baseDir: string, users: User[]) => writeJson(usersPath(baseDir), { users });

export const addUser = async (baseDir: string, name: string, password: string, role: Role) => {
  if (!NAME_PATTERN.test(name)) {
    throw new Error("User names use 1 to 32 letters, digits, dots, dashes or underscores");
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Passwords need at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  const users = readUsers(baseDir);
  if (users.some((u) => u.name === name)) throw new Error(`User already exists: ${name}`);
  users.push({ name, role, passwordHash: await hashPassword(password), createdAt: new Date().toISOString() });
  writeUsers(baseDir, users);
};

export const removeUser = (baseDir: string, name: string) => {
  const users = readUsers(baseDir);
  const remaining = users.filter((u) => u.name !== name);
  if (remaining.length === users.length) throw new Error(`No such user: ${name}`);
  if (users.some((u) => u.role === "admin") && !remaining.some((u) => u.role === "admin") && remaining.length > 0) {
    throw new Error("Cannot remove the last admin while other users remain");
  }
  writeUsers(baseDir, remaining);
};

export const setPassword = async (baseDir: string, name: string, password: string) => {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Passwords need at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  const users = readUsers(baseDir);
  const user = users.find((u) => u.name === name);
  if (!user) throw new Error(`No such user: ${name}`);
  user.passwordHash = await hashPassword(password);
  writeUsers(baseDir, users);
};

/** Create an API token that acts as the user. Returns the token, which is not stored. */
export const createToken = (baseDir: string, userName: string, name: string) => {
  const users = readUsers(baseDir);
  const user = users.find((u) => u.name === userName);
  if (!user) throw new Error(`No such user: ${userName}`);
  const id = randomBytes(4).toString("hex");
  // The prefix lets secret scanners recognise leaked tokens.
  const token = `homfy_${randomBytes(32).toString("base64url")}`;
  user.tokens = [...(user.tokens ?? []), { id, name, hash: sha256(token), createdAt: new Date().toISOString() }];
  writeUsers(baseDir, users);
  return { id, token };
};

export const listTokens = (baseDir: string) =>
  readUsers(baseDir).flatMap((u) =>
    (u.tokens ?? []).map(({ id, name, createdAt }) => ({ id, user: u.name, role: u.role, name, createdAt })),
  );

/** Revoke the token with this value. Returns whether it existed. */
export const revokeTokenValue = (baseDir: string, token: string) => {
  const hash = sha256(token);
  const id = listTokenHashes(baseDir).find((t) => t.hash === hash)?.id;
  if (id) revokeToken(baseDir, id);
  return id !== undefined;
};

const listTokenHashes = (baseDir: string) => readUsers(baseDir).flatMap((u) => u.tokens ?? []);

export const revokeToken = (baseDir: string, id: string) => {
  const users = readUsers(baseDir);
  const user = users.find((u) => u.tokens?.some((t) => t.id === id));
  if (!user) throw new Error(`No such token: ${id}`);
  user.tokens = user.tokens!.filter((t) => t.id !== id);
  writeUsers(baseDir, users);
};

// ── Server-side authentication ──────────────────────────────

export interface Auth {
  /** Login is required once at least one user exists. */
  enabled(): boolean;
  /** Returns a session token, or undefined for a wrong name or password. */
  login(name: string, password: string): Promise<{ token: string; user: SessionUser; maxAge: number } | undefined>;
  logout(token: string): void;
  /** Create an API token for a user who proves their password, as `homfy login` does. */
  createToken(name: string, password: string, label: string): Promise<{ token: string; user: SessionUser } | undefined>;
  revokeToken(token: string): void;
  sessionUser(token: string | undefined): SessionUser | undefined;
  /** The user an API token acts as, or undefined if it is unknown or revoked. */
  tokenUser(token: string): SessionUser | undefined;
}

export const createAuth = (baseDir: string): Auth => {
  const sessionsPath = join(baseDir, "sessions.json");
  let users: User[] = [];
  let usersVersion = "";

  // Pick up users added or changed by the CLI while the server runs. Every write replaces the file, so
  // its inode changes even when the modification time's resolution is too coarse to tell.
  const currentUsers = () => {
    const stat = existsSync(usersPath(baseDir)) ? statSync(usersPath(baseDir)) : undefined;
    const version = stat ? `${stat.mtimeMs}:${stat.ino}:${stat.size}` : "";
    if (version !== usersVersion) {
      users = readUsers(baseDir);
      usersVersion = version;
    }
    return users;
  };

  let sessions: Session[] = existsSync(sessionsPath)
    ? (JSON.parse(readFileSync(sessionsPath, "utf-8")) as Session[])
    : [];
  const saveSessions = () => {
    const now = Date.now();
    sessions = sessions.filter((s) => s.expiresAt > now);
    writeJson(sessionsPath, sessions);
  };

  return {
    enabled: () => currentUsers().length > 0,

    async login(name, password) {
      const user = currentUsers().find((u) => u.name === name);
      const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
      if (!user || !ok) return undefined;
      const token = randomBytes(32).toString("base64url");
      const maxAge = SESSION_DAYS * 24 * 60 * 60;
      sessions.push({
        tokenHash: sha256(token),
        name: user.name,
        credential: sha256(user.passwordHash),
        expiresAt: Date.now() + maxAge * 1000,
      });
      saveSessions();
      return { token, user: { name: user.name, role: user.role }, maxAge };
    },

    async createToken(name, password, label) {
      const user = currentUsers().find((u) => u.name === name);
      const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
      if (!user || !ok) return undefined;
      const { token } = createToken(baseDir, user.name, label);
      return { token, user: { name: user.name, role: user.role } };
    },

    revokeToken(token) {
      revokeTokenValue(baseDir, token);
    },

    logout(token) {
      const tokenHash = sha256(token);
      sessions = sessions.filter((s) => s.tokenHash !== tokenHash);
      saveSessions();
    },

    sessionUser(token) {
      if (!token) return undefined;
      const tokenHash = sha256(token);
      const session = sessions.find((s) => s.tokenHash === tokenHash && s.expiresAt > Date.now());
      const user = session && currentUsers().find((u) => u.name === session.name);
      if (!user || sha256(user.passwordHash) !== session!.credential) return undefined;
      return { name: user.name, role: user.role };
    },

    tokenUser(token) {
      const hash = sha256(token);
      const user = currentUsers().find((u) => u.tokens?.some((t) => t.hash === hash));
      return user && { name: user.name, role: user.role };
    },
  };
};

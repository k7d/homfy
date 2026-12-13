// `homfy user …` commands. They edit users.json directly, so they work whether or not the server runs.

import { createInterface } from "node:readline";
import {
  addUser,
  createToken,
  listTokens,
  readUsers,
  removeUser,
  revokeToken,
  setPassword,
  type Role,
} from "../core/users.js";

/** Read a password without echoing it, or the first line of stdin when it is not a terminal. */
export const readPassword = (prompt: string): Promise<string> => {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    return new Promise((resolve) => {
      const lines = createInterface({ input: stdin });
      lines.once("line", (line) => {
        // Resolve before closing: close() synchronously fires the "close" handler below.
        resolve(line);
        lines.close();
      });
      lines.once("close", () => resolve(""));
    });
  }
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.off("data", onData);
          stdin.setRawMode(false);
          stdin.pause();
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") process.exit(130);
        value = ch === "\u007f" ? value.slice(0, -1) : value + ch;
      }
    };
    stdin.on("data", onData);
  });
};

const askNewPassword = async (): Promise<string> => {
  const password = await readPassword("Password: ");
  if (process.stdin.isTTY && (await readPassword("Repeat password: ")) !== password) {
    throw new Error("Passwords do not match");
  }
  return password;
};

export const userAdd = async (home: string, name: string, role: Role) => {
  const first = readUsers(home).length === 0;
  if (first && role !== "admin") throw new Error("The first user must be an admin: add --admin");
  await addUser(home, name, await askNewPassword(), role);
  console.log(`Added ${role} ${name}`);
  if (first) console.log("Logins are now required for the web UI and for API clients on other machines.");
};

export const userRemove = (home: string, name: string) => {
  removeUser(home, name);
  console.log(`Removed ${name}`);
  if (readUsers(home).length === 0) console.log("No users remain, so logins are no longer required.");
};

export const userPasswd = async (home: string, name: string) => {
  await setPassword(home, name, await askNewPassword());
  console.log(`Changed the password for ${name}; their existing sessions have ended`);
};

export const userList = (home: string, json: boolean) => {
  const users = readUsers(home).map(({ name, role, createdAt }) => ({ name, role, createdAt }));
  if (json) {
    console.log(JSON.stringify(users));
    return;
  }
  if (users.length === 0) {
    console.log("No users. Add an admin with: homfy user add <name> --admin");
    return;
  }
  for (const u of users) console.log(`${u.name}  ${u.role}`);
};

export const tokenCreate = (home: string, user: string, name: string) => {
  const { id, token } = createToken(home, user, name);
  console.log(`Created token ${id} for ${user}. It is shown only once:\n\n  ${token}\n`);
  console.log("On the other machine, set HOMFY_TOKEN, or add it to that machine's ~/.homfy/settings.json:");
  console.log(`  { "server": { "host": "<this machine>", "port": 7331 }, "client": { "token": "${token}" } }`);
};

export const tokenList = (home: string, json: boolean) => {
  const tokens = listTokens(home);
  if (json) {
    console.log(JSON.stringify(tokens));
    return;
  }
  if (tokens.length === 0) {
    console.log("No tokens. Create one with: homfy token create <user>");
    return;
  }
  for (const t of tokens) console.log(`${t.id}  ${t.user} (${t.role})  ${t.name}  ${t.createdAt.slice(0, 10)}`);
};

export const tokenRevoke = (home: string, id: string) => {
  revokeToken(home, id);
  console.log(`Revoked token ${id}`);
};

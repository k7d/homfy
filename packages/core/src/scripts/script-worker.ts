/**
 * Script worker — runs all Homfy scripts in a single Worker thread.
 *
 * Scripts are simple TypeScript files that use `trigger`, `log`, `set`
 * from "homfy" and import the generated schema for type-safe property
 * references.
 *
 * The worker receives script paths, the source directory, and initial
 * property values via workerData, initializes the script API context,
 * and loads each script file with jiti.
 */

import { basename, join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import type { MainToScriptMessage, ScriptToMainMessage } from "../core/types.js";

// ── Helpers ─────────────────────────────────────────────────

const send = (msg: ScriptToMainMessage) => parentPort!.postMessage(msg);

const formatError = (err: unknown): string => {
  if (err instanceof Error) return err.stack ?? err.message;
  return String(err);
};

// ── Script loading ──────────────────────────────────────────

const run = async () => {
  const scriptPaths: string[] = workerData.scriptPaths;
  const sourceDir: string = workerData.sourceDir;
  const initialValues: Record<string, Record<string, unknown>> = workerData.propertyValues ?? {};

  // Create jiti with "homfy" alias pointing to core source
  const { createJiti } = await import("jiti");
  const jiti = createJiti(import.meta.url, {
    alias: { homfy: join(sourceDir, "index") },
  });

  // Import homfy module and initialize the script context
  const homfy = (await jiti.import(join(sourceDir, "index"))) as {
    _initScriptContext: (send: (msg: ScriptToMainMessage) => void) => void;
    _setCurrentScript: (name: string | null) => void;
    _handleTriggerFired: (triggerId: string, event: unknown) => Promise<void>;
    _initPropertyValues: (values: Record<string, Record<string, unknown>>) => void;
    _handlePropertyUpdate: (objectName: string, propertyName: string, value: unknown) => void;
    _handleActionResult: (requestId: string, value: unknown, error?: string) => void;
  };

  homfy._initScriptContext(send);
  homfy._initPropertyValues(initialValues);

  // Load each script file
  for (const scriptPath of scriptPaths) {
    const name = basename(scriptPath, ".ts");
    try {
      homfy._setCurrentScript(name);
      await jiti.import(scriptPath);
      send({ kind: "log", level: "info", msg: `Loaded script: ${name}` });
    } catch (err) {
      send({
        kind: "log",
        level: "error",
        msg: `Failed to load script ${name}: ${formatError(err)}`,
      });
    } finally {
      homfy._setCurrentScript(null);
    }
  }

  // Signal ready
  send({ kind: "ready" });

  // Listen for messages from main thread
  parentPort!.on("message", async (msg: MainToScriptMessage) => {
    try {
      if (msg.kind === "trigger-fired") {
        try {
          await homfy._handleTriggerFired(msg.triggerId, msg.event);
        } catch (err) {
          send({ kind: "log", level: "error", msg: `Trigger handler error: ${formatError(err)}` });
        }
      } else if (msg.kind === "property-update") {
        homfy._handlePropertyUpdate(msg.objectName, msg.propertyName, msg.value);
      } else if (msg.kind === "action-result") {
        homfy._handleActionResult(msg.requestId, msg.value, msg.error);
      }
    } catch (err) {
      send({ kind: "log", level: "error", msg: `Error handling message: ${formatError(err)}` });
    }
  });
};

run().catch((err) => {
  const sendError = (msg: ScriptToMainMessage) => parentPort!.postMessage(msg);
  sendError({ kind: "log", level: "error", msg: `Script worker failed: ${formatError(err)}` });
  process.exit(1);
});

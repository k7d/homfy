import { createMcpHonoApp } from "@modelcontextprotocol/hono";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Context, Hono } from "hono";
import { readFileSync } from "node:fs";
import * as z from "zod/v4";

const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  version: string;
};

export const createMcpEndpoint = (api: Hono) => {
  const call = async (action: string, body: unknown = {}) => {
    const response = await api.request(`/api/${action}`, {
      method: "POST",
      // In-process call; the MCP endpoint has already validated the client's Host and Origin.
      headers: { "Content-Type": "application/json", Host: "localhost" },
      body: JSON.stringify(body),
    });
    return {
      content: [{ type: "text" as const, text: await response.text() }],
      isError: !response.ok,
    };
  };

  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "homfy", version });
    const readOnly = { readOnlyHint: true, openWorldHint: false };
    const control = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
    const propertyFilter = z
      .string()
      .min(1)
      .describe(
        "Property path or filter, e.g. livingRoom.on, *.brightness, or *.on=true. Without *, dot-separated components match anywhere in the path.",
      );

    server.registerTool(
      "list_plugins",
      {
        description: "List loaded Homfy plugins and their status.",
        inputSchema: z.object({}),
        annotations: readOnly,
      },
      () => call("plugins.list"),
    );

    server.registerTool(
      "list_objects",
      {
        description:
          "Discover Homfy objects, including their current properties, events, and actions. Optionally restrict to one plugin.",
        inputSchema: z.object({ pluginId: z.string().min(1).optional() }),
        annotations: readOnly,
      },
      (args) => call("objects.list", args),
    );

    server.registerTool(
      "get_object",
      {
        description: "Get one Homfy object by its exact name, with current properties, events, and actions.",
        inputSchema: z.object({ name: z.string().min(1) }),
        annotations: readOnly,
      },
      (args) => call("objects.get", args),
    );

    server.registerTool(
      "get_properties",
      {
        description:
          "Read current property values, types, and writability. Omit filter to list all state and configuration properties.",
        inputSchema: z.object({ filter: propertyFilter.optional() }),
        annotations: readOnly,
      },
      (args) => call("props.get", args),
    );

    server.registerTool(
      "set_properties",
      {
        description:
          "Set every writable property matching the filter. This can control physical devices. Use get_properties first to inspect matches. Writes are not atomic: earlier matches may change before an error. Success means the request was dispatched; read back to confirm device state.",
        inputSchema: z.object({
          filter: propertyFilter,
          value: z.union([z.boolean(), z.number(), z.string(), z.null()]),
        }),
        annotations: control,
      },
      (args) => call("props.set", args),
    );

    server.registerTool(
      "list_actions",
      {
        description:
          "List available object actions and their positional parameter names. Optionally filter action paths with * wildcards or dot-separated components.",
        inputSchema: z.object({ filter: z.string().min(1).optional() }),
        annotations: readOnly,
      },
      (args) => call("actions.list", args),
    );

    server.registerTool(
      "run_action",
      {
        description:
          "Run an action using its exact objectName.actionName path and positional arguments from list_actions. Actions can control physical devices and may not be safe to repeat.",
        inputSchema: z.object({ name: z.string().min(1), args: z.array(z.json()).optional() }),
        annotations: control,
      },
      (args) => call("actions.run", args),
    );

    return server;
  });

  const app = createMcpHonoApp();
  app.all("/", (c: Context) => handler.fetch(c.req.raw, { parsedBody: c.get("parsedBody") }));
  return { app, close: () => handler.close() };
};

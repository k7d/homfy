// Client for the Homfy HTTP API, served from the same origin as the UI.

export type PropertyValue = boolean | number | string | null;

export interface HomfyProperty {
  name: string;
  type: "boolean" | "integer" | "float" | "string" | "color" | "blob";
  writable: boolean;
  statistics?: "measurement" | "total" | "none";
  value: PropertyValue;
}

export interface HomfyObject {
  pluginId: string;
  objectId: string;
  name: string;
  meta: { name?: string };
  properties: Record<string, HomfyProperty>;
  actions: Record<string, { params: string[] }>;
}

export interface PluginInfo {
  id: string;
  status: string;
  error?: string;
}

export interface HistorySeries {
  objectName: string;
  property: string;
  statistics: "measurement" | "total" | "none";
  resolution: "raw" | "5m" | "1h";
  points: Array<[string, ...Array<PropertyValue>]>;
}

export type WatchEvent =
  | { type: "property_current"; objectName: string; property: string; value: PropertyValue }
  | { type: "property_changed"; objectName: string; property: string; newValue: PropertyValue }
  | { type: "object_event"; objectName: string };

export type Role = "admin" | "member";

export interface Me {
  authRequired: boolean;
  user: { name: string; role: Role } | null;
  /** The caller's rights: admin when logins are off. */
  role: Role | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const rpc = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
  const res = await fetch(`api/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as T & { error?: string };
  if (!res.ok) throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status);
  return data;
};

/**
 * Stream property changes, reconnecting with backoff. `onConnected` runs on every (re)connect, before
 * the server's snapshot of current values arrives, and `onUnauthorized` when the session has ended.
 * Returns a function that stops watching.
 */
export const watch = (
  onEvent: (event: WatchEvent) => void,
  onStatus: (connected: boolean) => void,
  onConnected: () => void,
  onUnauthorized: () => void,
): (() => void) => {
  let stopped = false;
  let controller = new AbortController();

  const run = async () => {
    let backoff = 1000;
    // eslint-disable-next-line no-unmodified-loop-condition -- set by the returned stop function
    while (!stopped) {
      controller = new AbortController();
      try {
        const res = await fetch("api/props.watch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
          signal: controller.signal,
        });
        if (res.status === 401) {
          onUnauthorized();
          return;
        }
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        onConnected();
        onStatus(true);
        backoff = 1000;
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          let end: number;
          while ((end = buffer.indexOf("\n\n")) !== -1) {
            const message = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = message.split("\n").find((line) => line.startsWith("data: "));
            if (data) onEvent(JSON.parse(data.slice(6)) as WatchEvent);
          }
        }
      } catch {
        // Reconnect below.
      }
      if (stopped) return;
      onStatus(false);
      await new Promise((resolve) => setTimeout(resolve, backoff));
      backoff = Math.min(backoff * 2, 30_000);
    }
  };
  void run();

  return () => {
    stopped = true;
    controller.abort();
  };
};

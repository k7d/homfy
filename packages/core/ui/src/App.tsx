import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  rpc,
  watch,
  type HomfyObject,
  type Me,
  type PluginInfo,
  type PropertyValue,
  type WatchEvent,
} from "./api";
import { Login } from "./Login";
import { ObjectCard } from "./ObjectCard";

export interface Actions {
  setProperty(objectName: string, property: string, value: PropertyValue): Promise<void>;
  runAction(objectName: string, action: string, args: unknown[]): Promise<void>;
  rename(oldName: string, newName: string): Promise<void>;
  setDisplayName(objectName: string, displayName: string): Promise<void>;
}

const withValue = (objects: HomfyObject[], objectName: string, property: string, value: PropertyValue) =>
  objects.map((o) => {
    const prop = o.name === objectName ? o.properties[property] : undefined;
    return prop ? { ...o, properties: { ...o.properties, [property]: { ...prop, value } } } : o;
  });

const Home = ({ me, onSignOut, onUnauthorized }: { me: Me; onSignOut: () => void; onUnauthorized: () => void }) => {
  const [objects, setObjects] = useState<HomfyObject[]>();
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [connected, setConnected] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string>();

  const report = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) onUnauthorized();
      else setError(e instanceof Error ? e.message : String(e));
    },
    [onUnauthorized],
  );

  // Values streamed while a reload is in flight, replayed over its result, which may be older.
  const streamedDuringReload = useRef(new Set<Map<string, [string, string, PropertyValue]>>());

  const reload = useCallback(() => {
    const streamed = new Map<string, [string, string, PropertyValue]>();
    streamedDuringReload.current.add(streamed);
    Promise.all([rpc<HomfyObject[]>("objects.list"), rpc<PluginInfo[]>("plugins.list")])
      .then(([o, p]) => {
        let next = o;
        for (const [objectName, property, value] of streamed.values()) {
          next = withValue(next, objectName, property, value);
        }
        setObjects(next);
        setPlugins(p);
      })
      .catch(report)
      .finally(() => streamedDuringReload.current.delete(streamed));
  }, [report]);

  useEffect(() => {
    // Plugins add an object and then its properties one message at a time, so reload once they settle.
    let reloadTimer: ReturnType<typeof setTimeout> | undefined;
    const onEvent = (event: WatchEvent) => {
      if (event.type === "object_event") return;
      if (event.type === "object_changed") {
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(reload, 300);
        return;
      }
      const value = event.type === "property_current" ? event.value : event.newValue;
      for (const streamed of streamedDuringReload.current) {
        streamed.set(`${event.objectName}\0${event.property}`, [event.objectName, event.property, value]);
      }
      setObjects((current) => current && withValue(current, event.objectName, event.property, value));
    };
    // Reload on every (re)connect: plugins may have added objects while the stream was down.
    const stop = watch(onEvent, setConnected, reload, onUnauthorized);
    return () => {
      clearTimeout(reloadTimer);
      stop();
    };
  }, [reload, onUnauthorized]);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(undefined), 6000);
    return () => clearTimeout(timer);
  }, [error]);

  const actions = useMemo<Actions>(
    () => ({
      setProperty: (objectName, property, value) =>
        rpc("props.set", { filter: `${objectName}.${property}`, value }).then(() => undefined, report),
      runAction: (objectName, action, args) =>
        rpc("actions.run", { name: `${objectName}.${action}`, args }).then(() => undefined, report),
      rename: (oldName, newName) => rpc("objects.rename", { oldName, newName }).then(reload, report),
      setDisplayName: (name, displayName) => rpc("objects.setDisplayName", { name, displayName }).then(reload, report),
    }),
    [reload, report],
  );

  const groups = useMemo(() => {
    const query = search.trim().toLowerCase();
    const byPlugin = new Map<string, HomfyObject[]>();
    for (const p of plugins) byPlugin.set(p.id, []);
    for (const o of objects ?? []) {
      const matches = !query || `${o.name} ${o.meta.name ?? ""}`.toLowerCase().includes(query);
      if (!byPlugin.has(o.pluginId)) byPlugin.set(o.pluginId, []);
      if (matches) byPlugin.get(o.pluginId)!.push(o);
    }
    return [...byPlugin]
      .filter(([, list]) => !query || list.length > 0)
      .toSorted(([a], [b]) => Number(a === "_clock") - Number(b === "_clock"))
      .map(([id, list]) => ({ plugin: plugins.find((p) => p.id === id), id, objects: list }));
  }, [objects, plugins, search]);

  return (
    <>
      <header className="topbar">
        <h1>Homfy</h1>
        <input
          className="search"
          type="search"
          placeholder="Filter objects"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <span className={`status ${connected ? "live" : ""}`} title={connected ? "Live updates" : "Reconnecting"}>
          {connected ? "Live" : "Offline"}
        </span>
        {me.user && (
          <span className="account">
            <span title={me.user.role}>{me.user.name}</span>
            <button className="button" onClick={onSignOut}>
              Sign out
            </button>
          </span>
        )}
      </header>
      <main>
        {!objects && !error && <p className="empty">Loading…</p>}
        {objects && groups.length === 0 && <p className="empty">No objects match “{search}”.</p>}
        {groups.map(({ id, plugin, objects: list }) => (
          <section key={id} className="group">
            <h2>
              {id === "_clock" ? "Clock" : id}
              {plugin && plugin.status !== "running" && <span className="badge warn">{plugin.status}</span>}
            </h2>
            {plugin?.error && <p className="plugin-error">{plugin.error}</p>}
            <div className="grid">
              {list.map((o) => (
                <ObjectCard
                  key={`${o.pluginId}.${o.objectId}`}
                  object={o}
                  actions={actions}
                  admin={me.role === "admin"}
                />
              ))}
            </div>
          </section>
        ))}
      </main>
      {error && (
        <div className="toast" role="alert" onClick={() => setError(undefined)}>
          {error}
        </div>
      )}
    </>
  );
};

export const App = () => {
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    rpc<Me>("auth.me")
      .then(setMe)
      .catch((e: Error) =>
        setError(
          e instanceof ApiError && e.status === 403
            ? "This Homfy has no users yet, so it only accepts browsers on the machine it runs on. Add an admin there with: homfy user add <name> --admin"
            : e.message,
        ),
      );
  }, []);

  const onUnauthorized = useCallback(() => setMe((m) => m && { ...m, user: null, role: null }), []);
  const onSignOut = useCallback(() => {
    void rpc("auth.logout").finally(onUnauthorized);
  }, [onUnauthorized]);

  if (error) return <p className="empty">{error}</p>;
  if (!me) return <p className="empty">Loading…</p>;
  if (me.authRequired && !me.user) {
    return <Login onLogin={(user) => setMe({ ...me, user, role: user.role })} />;
  }
  return <Home me={me} onSignOut={onSignOut} onUnauthorized={onUnauthorized} />;
};

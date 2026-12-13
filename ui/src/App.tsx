import { useCallback, useEffect, useMemo, useState } from "react";
import { rpc, watch, type HomfyObject, type PluginInfo, type PropertyValue, type WatchEvent } from "./api";
import { ObjectCard } from "./ObjectCard";

export interface Actions {
  setProperty(objectName: string, property: string, value: PropertyValue): Promise<void>;
  runAction(objectName: string, action: string, args: unknown[]): Promise<void>;
  rename(oldName: string, newName: string): Promise<void>;
}

const withValue = (objects: HomfyObject[], objectName: string, property: string, value: PropertyValue) =>
  objects.map((o) => {
    const prop = o.name === objectName ? o.properties[property] : undefined;
    return prop ? { ...o, properties: { ...o.properties, [property]: { ...prop, value } } } : o;
  });

export const App = () => {
  const [objects, setObjects] = useState<HomfyObject[]>();
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [connected, setConnected] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string>();

  const report = useCallback((e: unknown) => setError(e instanceof Error ? e.message : String(e)), []);

  const reload = useCallback(() => {
    Promise.all([rpc<HomfyObject[]>("objects.list"), rpc<PluginInfo[]>("plugins.list")])
      .then(([o, p]) => {
        setObjects(o);
        setPlugins(p);
      })
      .catch(report);
  }, [report]);

  useEffect(() => {
    const onEvent = (event: WatchEvent) => {
      if (event.type === "object_event") return;
      const value = event.type === "property_current" ? event.value : event.newValue;
      setObjects((current) => current && withValue(current, event.objectName, event.property, value));
    };
    // Reload on every (re)connect: plugins may have added objects while the stream was down.
    return watch(onEvent, setConnected, reload);
  }, [reload]);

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
                <ObjectCard key={`${o.pluginId}.${o.objectId}`} object={o} actions={actions} />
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

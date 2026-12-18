import { useState, type KeyboardEvent } from "react";
import type { HomfyObject, HomfyProperty, PropertyValue } from "./api";
import type { Actions } from "./App";
import { HistoryChart } from "./HistoryChart";

/** Text that turns into a field on click. Enter commits a changed value; Escape or blur cancels. */
const EditableText = ({
  className,
  label,
  value,
  onCommit,
}: {
  className: string;
  label: string;
  value: string;
  onCommit: (value: string) => void;
}) => {
  const [draft, setDraft] = useState<string>();
  if (draft === undefined) {
    return (
      <button className={className} title="Rename" onClick={() => setDraft(value)}>
        {value}
      </button>
    );
  }
  const finish = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") setDraft(undefined);
    if (e.key !== "Enter") return;
    const next = draft.trim();
    if (next && next !== value) onCommit(next);
    setDraft(undefined);
  };
  return (
    <input
      className={`field ${className}-input`}
      aria-label={label}
      autoFocus
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={finish}
      onBlur={() => setDraft(undefined)}
    />
  );
};

const formatNumber = (n: number) => String(Number(n.toFixed(3)));

const hasHistory = (p: HomfyProperty) =>
  (p.type === "integer" || p.type === "float" || p.type === "boolean") && p.statistics !== "none";

/** Text field that keeps the user's draft while focused and commits on Enter or blur. */
const DraftInput = ({
  label,
  value,
  numeric,
  onCommit,
}: {
  label: string;
  value: PropertyValue;
  numeric: boolean;
  onCommit: (raw: string) => void;
}) => {
  const [draft, setDraft] = useState<string>();
  const shown = value === null ? "" : String(value);
  const commit = () => {
    if (draft !== undefined && draft !== shown) onCommit(draft);
    setDraft(undefined);
  };
  return (
    <input
      className="field"
      aria-label={label}
      type={numeric ? "number" : "text"}
      step="any"
      value={draft ?? shown}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setDraft(undefined);
      }}
    />
  );
};

export const Switch = ({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) => (
  <button
    className={`switch ${on ? "on" : ""}`}
    role="switch"
    aria-checked={on}
    aria-label={label}
    onClick={() => onChange(!on)}
  >
    <span />
  </button>
);

const Value = ({ prop, onSet }: { prop: HomfyProperty; onSet: (value: PropertyValue) => void }) => {
  const { type, value, writable } = prop;
  if (type === "blob") return <span className="muted">binary</span>;
  if (writable) {
    if (type === "boolean") return <Switch on={value === true} onChange={onSet} label={prop.name} />;
    if (type === "color") {
      return (
        <input
          className="color"
          type="color"
          aria-label={prop.name}
          value={`#${typeof value === "string" ? value : "000000"}`}
          onChange={(e) => onSet(e.target.value.slice(1))}
        />
      );
    }
    const numeric = type === "integer" || type === "float";
    return (
      <DraftInput
        label={prop.name}
        value={value}
        numeric={numeric}
        onCommit={(raw) => onSet(numeric ? Number(raw) : raw)}
      />
    );
  }
  if (value === null) return <span className="muted">—</span>;
  if (type === "boolean") return <span className={`pill ${value ? "on" : ""}`}>{value ? "On" : "Off"}</span>;
  if (type === "color") {
    return (
      <span className="value">
        <span className="swatch" style={{ background: `#${String(value)}` }} />#{String(value)}
      </span>
    );
  }
  return <span className="value">{typeof value === "number" ? formatNumber(value) : String(value)}</span>;
};

const parseArg = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

const ActionButton = ({ name, params, run }: { name: string; params: string[]; run: (args: unknown[]) => void }) => {
  const [args, setArgs] = useState<string[]>(() => params.map(() => ""));
  return (
    <form
      className="action"
      onSubmit={(e) => {
        e.preventDefault();
        run(args.map(parseArg));
      }}
    >
      {params.map((param, i) => (
        <input
          key={param}
          className="field"
          aria-label={`${name} ${param}`}
          placeholder={param}
          value={args[i]}
          onChange={(e) => setArgs(args.map((a, j) => (j === i ? e.target.value : a)))}
        />
      ))}
      <button className="button" type="submit">
        {name}
      </button>
    </form>
  );
};

export const ObjectCard = ({ object, actions, admin }: { object: HomfyObject; actions: Actions; admin: boolean }) => {
  const [chart, setChart] = useState<string>();

  const power =
    object.properties.on?.type === "boolean" && object.properties.on.writable ? object.properties.on : undefined;
  const props = Object.values(object.properties).filter((p) => p !== power);
  const state = props.filter((p) => !p.name.startsWith("config."));
  // Only admins can change settings.
  const config = props.filter((p) => p.name.startsWith("config.")).map((p) => (admin ? p : { ...p, writable: false }));
  const set = (name: string) => (value: PropertyValue) => void actions.setProperty(object.name, name, value);

  const row = (p: HomfyProperty, label = p.name) => (
    <div key={p.name} className="row">
      <div className="prop">
        <span className="label">{label}</span>
        <Value prop={p} onSet={set(p.name)} />
        {hasHistory(p) && (
          <button
            className={`chart-toggle ${chart === p.name ? "active" : ""}`}
            aria-label={`History of ${p.name}`}
            title="History"
            onClick={() => setChart(chart === p.name ? undefined : p.name)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2 13h12M3 10l3-3 3 2 4-5" />
            </svg>
          </button>
        )}
      </div>
      {chart === p.name && <HistoryChart objectName={object.name} prop={p} />}
    </div>
  );

  const title = object.meta.name ?? object.name;

  return (
    <article className="card">
      <header className="card-header">
        <div className="titles">
          <h3>
            {admin && object.displayNameWritable ? (
              <EditableText
                className="display-name"
                label="Device name"
                value={title}
                onCommit={(name) => void actions.setDisplayName(object.name, name)}
              />
            ) : (
              title
            )}
          </h3>
          {admin ? (
            <EditableText
              className="object-name"
              label="Object name"
              value={object.name}
              onCommit={(name) => void actions.rename(object.name, name)}
            />
          ) : (
            <span className="object-name">{object.name}</span>
          )}
        </div>
        {power && <Switch on={power.value === true} onChange={set("on")} label={`${object.name} on`} />}
      </header>
      {state.map((p) => row(p))}
      {Object.keys(object.actions).length > 0 && (
        <div className="actions">
          {Object.entries(object.actions).map(([name, def]) => (
            <ActionButton
              key={name}
              name={name}
              params={def.params}
              run={(args) => void actions.runAction(object.name, name, args)}
            />
          ))}
        </div>
      )}
      {config.length > 0 && (
        <details className="config">
          <summary>Settings</summary>
          {config.map((p) => row(p, p.name.slice("config.".length)))}
        </details>
      )}
    </article>
  );
};

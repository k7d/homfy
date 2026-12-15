import { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { rpc, type HistorySeries, type HomfyProperty } from "./api";

const RANGES = { "1h": 3600, "24h": 86_400, "7d": 7 * 86_400, "30d": 30 * 86_400 };
type Range = keyof typeof RANGES;

const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");

/** Re-render when the system switches between light and dark, so charts pick up the new colours. */
const useDarkScheme = () => {
  const [dark, setDark] = useState(darkScheme.matches);
  useEffect(() => {
    const onChange = () => setDark(darkScheme.matches);
    darkScheme.addEventListener("change", onChange);
    return () => darkScheme.removeEventListener("change", onChange);
  }, []);
  return dark;
};

const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const toNumber = (v: unknown) => (typeof v === "boolean" ? Number(v) : typeof v === "number" ? v : null);

/** uPlot columns and series for one history series. Times are in seconds, as uPlot expects. */
const build = (
  series: HistorySeries,
  boolean: boolean,
): Pick<uPlot.Options, "series" | "bands"> & { data: uPlot.AlignedData } => {
  const accent = cssVar("--accent");
  const xs = series.points.map((p) => Date.parse(p[0]) / 1000);
  if (series.resolution === "raw") {
    const ys = series.points.map((p) => toNumber(p[1]));
    // A value holds until the next change, so extend the last one to now.
    xs.push(Date.now() / 1000);
    ys.push(ys.at(-1) ?? null);
    return {
      data: [xs, ys],
      series: [{}, { stroke: accent, width: 2, paths: uPlot.paths.stepped!({ align: 1 }), points: { show: false } }],
    };
  }
  if (series.statistics === "total") {
    return {
      data: [xs, series.points.map((p) => toNumber(p[1]))],
      series: [{}, { label: "increase", stroke: accent, fill: accent, paths: uPlot.paths.bars!({ size: [0.7, 40] }) }],
    };
  }
  const band = `color-mix(in srgb, ${accent} ${boolean ? 0 : 18}%, transparent)`;
  return {
    data: [xs, ...[1, 2, 3].map((i) => series.points.map((p) => toNumber(p[i])))],
    series: [
      {},
      { label: "mean", stroke: accent, width: 2, points: { show: false } },
      { label: "min", stroke: "transparent", points: { show: false } },
      { label: "max", stroke: "transparent", points: { show: false } },
    ],
    bands: [{ series: [3, 2], fill: band }],
  };
};

export const HistoryChart = ({ objectName, prop }: { objectName: string; prop: HomfyProperty }) => {
  const [range, setRange] = useState<Range>("24h");
  const [series, setSeries] = useState<HistorySeries | null>();
  const [error, setError] = useState<string>();
  const container = useRef<HTMLDivElement>(null);
  const boolean = prop.type === "boolean";
  const dark = useDarkScheme();

  useEffect(() => {
    let cancelled = false;
    setSeries(undefined);
    setError(undefined);
    rpc<HistorySeries[]>("history.get", { filter: `${objectName}.${prop.name}`, from: range, limit: 1500 })
      .then((all) => {
        if (!cancelled) setSeries(all.find((s) => s.objectName === objectName && s.property === prop.name) ?? null);
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [objectName, prop.name, range]);

  useEffect(() => {
    const el = container.current;
    if (!el || !series) return;
    const muted = cssVar("--muted");
    const grid = cssVar("--border");
    const axis = { stroke: muted, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid, width: 1 } };
    const { data, ...chart } = build(series, boolean);
    // Show the whole chosen range, even where nothing was recorded yet.
    const now = Date.now() / 1000;
    const x = { time: true, range: (): uPlot.Range.MinMax => [now - RANGES[range], now] };
    const plot = new uPlot(
      {
        width: el.clientWidth,
        height: 150,
        legend: { show: false },
        cursor: { y: false },
        scales: boolean && series.resolution === "raw" ? { x, y: { range: [-0.1, 1.1] } } : { x },
        axes: [
          axis,
          {
            ...axis,
            size: 44,
            values:
              boolean && series.resolution === "raw"
                ? (_u, splits) => splits.map((v) => (v === 1 ? "on" : v === 0 ? "off" : ""))
                : undefined,
          },
        ],
        ...chart,
      },
      data,
      el,
    );
    const resize = new ResizeObserver(() => plot.setSize({ width: el.clientWidth, height: 150 }));
    resize.observe(el);
    return () => {
      resize.disconnect();
      plot.destroy();
    };
  }, [series, boolean, range, dark]);

  const note =
    series && series.resolution !== "raw"
      ? `${series.resolution} ${series.statistics === "total" ? "increase" : boolean ? "share of time on" : "mean, min to max"}`
      : "";

  return (
    <div className="chart">
      <div className="chart-bar">
        <div className="ranges" role="group" aria-label="Range">
          {(Object.keys(RANGES) as Range[]).map((r) => (
            <button key={r} className={r === range ? "active" : ""} onClick={() => setRange(r)}>
              {r}
            </button>
          ))}
        </div>
        <span className="muted">{note}</span>
      </div>
      {error && <p className="muted">{error}</p>}
      {series === undefined && !error && <p className="muted">Loading…</p>}
      {series === null && <p className="muted">No history in this range.</p>}
      {series && <div ref={container} className="plot" />}
    </div>
  );
};

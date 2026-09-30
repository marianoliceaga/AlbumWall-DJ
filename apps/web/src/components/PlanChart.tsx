import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  formatClock,
  formatSegment,
  type MixPlan,
  type SegmentSpec,
  type TargetCurve,
  type TimelineItem,
} from '@batidj/core';

interface Props {
  plan: MixPlan;
  timeline: TimelineItem[];
  curve: TargetCurve;
  segments?: SegmentSpec[];
  /** Session time being played, if any. */
  playheadSec?: number;
  activeIndex?: number;
  onSelect: (index: number) => void;
}

const HEIGHT = 260;
const MARGIN = { top: 30, right: 16, bottom: 28, left: 44 };
const TARGET_SAMPLES = 240;

function niceStep(range: number, targetTicks: number): number {
  const raw = range / targetTicks;
  const steps = [1, 2, 5, 10, 20, 50];
  return steps.find((s) => s >= raw) ?? 100;
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(
      ([entry]) => entry && setWidth(Math.max(280, entry.contentRect.width)),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/**
 * Target BPM (orange line, with a wash where the plan allows a range) against the effective BPM of
 * each planned track (blue steps), with segment boundaries and the playhead. Hover or arrow keys
 * show every value at that point; click plays from that track.
 */
export function PlanChart({
  plan,
  timeline,
  curve,
  segments,
  playheadSec,
  activeIndex,
  onSelect,
}: Props) {
  const { ref, width } = useWidth();
  const [hover, setHover] = useState<number | undefined>();
  const innerW = width - MARGIN.left - MARGIN.right;
  const innerH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const last = timeline[timeline.length - 1];
  const xMax = Math.max(plan.durationSec, last?.endSec ?? 0, 1);

  const targets = useMemo(
    () =>
      Array.from({ length: TARGET_SAMPLES + 1 }, (_, i) => {
        const t = (plan.durationSec * i) / TARGET_SAMPLES;
        return { t, ...curve.at(Math.min(t, plan.durationSec - 1e-6)) };
      }),
    [curve, plan.durationSec],
  );

  const values = [
    ...targets.flatMap((p) => [p.min, p.max]),
    ...timeline.map((i) => i.entry.effectiveBpm),
  ];
  const lo = Math.floor(Math.min(...values) - 2);
  const hi = Math.ceil(Math.max(...values) + 2);
  const step = niceStep(hi - lo, 5);
  const yTicks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) yTicks.push(v);
  const xStep = [60, 120, 300, 600, 900, 1200, 1800, 3600].find((s) => xMax / s <= 8) ?? 7200;
  const xTicks: number[] = [];
  for (let t = 0; t <= xMax; t += xStep) xTicks.push(t);

  const x = (t: number) => MARGIN.left + (t / xMax) * innerW;
  const y = (bpm: number) => MARGIN.top + ((hi - bpm) / (hi - lo)) * innerH;

  const targetPath = targets
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.t).toFixed(1)},${y(p.ideal).toFixed(1)}`)
    .join('');
  const hasBand = targets.some((p) => p.max - p.min > 0.1);
  const bandPath = hasBand
    ? `${targets.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.t).toFixed(1)},${y(p.max).toFixed(1)}`).join('')}${[
        ...targets,
      ]
        .reverse()
        .map((p) => `L${x(p.t).toFixed(1)},${y(p.min).toFixed(1)}`)
        .join('')}Z`
    : '';
  const slotEnd = (i: number) => timeline[i + 1]?.startSec ?? timeline[i]?.endSec ?? 0;
  const trackPath = timeline
    .map((item, i) => {
      const yy = y(item.entry.effectiveBpm).toFixed(1);
      return `${i === 0 ? 'M' : 'L'}${x(item.startSec).toFixed(1)},${yy}L${x(slotEnd(i)).toFixed(1)},${yy}`;
    })
    .join('');

  const indexAt = (t: number) => {
    let found = 0;
    timeline.forEach((item, i) => {
      if (item.startSec <= t) found = i;
    });
    return found;
  };
  const onPointer = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = ((e.clientX - box.left) / box.width) * xMax;
    setHover(indexAt(t));
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (timeline.length === 0) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const base = hover ?? activeIndex ?? 0;
      setHover(
        Math.min(timeline.length - 1, Math.max(0, base + (e.key === 'ArrowRight' ? 1 : -1))),
      );
    } else if (e.key === 'Enter' && hover !== undefined) onSelect(hover);
  };

  const hovered = hover !== undefined ? timeline[hover] : undefined;
  const hoverMid = hovered ? (hovered.startSec + slotEnd(hovered.index)) / 2 : 0;
  const hoverTarget = hovered ? curve.at(Math.min(hoverMid, plan.durationSec - 1e-6)).ideal : 0;
  const tooltipLeft = hovered ? Math.min(Math.max(x(hoverMid) - 110, 0), width - 220) : 0;

  return (
    <figure className="viz-root plan-chart" ref={ref}>
      <figcaption>
        <span className="chart-title">BPM a lo largo de la sesión</span>
        <span className="legend">
          <span className="legend-item">
            <span className="line-key series-1" aria-hidden="true" />
            BPM de las pistas
          </span>
          <span className="legend-item">
            <span className="line-key series-2" aria-hidden="true" />
            BPM objetivo
          </span>
        </span>
      </figcaption>
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={`Gráfica de BPM: ${timeline.length} pistas en ${formatClock(xMax)}. Usa las flechas para recorrer las pistas e Intro para reproducir.`}
        tabIndex={0}
        onKeyDown={onKey}
        onBlur={() => setHover(undefined)}
      >
        {yTicks.map((v) => (
          <g key={`y${v}`}>
            <line className="grid" x1={MARGIN.left} x2={width - MARGIN.right} y1={y(v)} y2={y(v)} />
            <text className="tick" x={MARGIN.left - 6} y={y(v)} dy="0.32em" textAnchor="end">
              {v}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={`x${t}`} className="tick" x={x(t)} y={HEIGHT - 8} textAnchor="middle">
            {formatClock(t)}
          </text>
        ))}
        <line
          className="axis"
          x1={MARGIN.left}
          x2={width - MARGIN.right}
          y1={HEIGHT - MARGIN.bottom}
          y2={HEIGHT - MARGIN.bottom}
        />

        {segments &&
          segments.length > 1 &&
          curve.boundariesSec.map((b, i) => {
            const start = i === 0 ? 0 : (curve.boundariesSec[i - 1] as number);
            const seg = segments[i];
            const labelX = x(start) + 4;
            const room = x(b) - x(start) - 8;
            return (
              <g key={`b${i}`}>
                {i < curve.boundariesSec.length - 1 && (
                  <line
                    className="boundary"
                    x1={x(b)}
                    x2={x(b)}
                    y1={MARGIN.top - 12}
                    y2={HEIGHT - MARGIN.bottom}
                  />
                )}
                {seg && room > 40 && (
                  <text className="segment-label" x={labelX} y={MARGIN.top - 16}>
                    {room > 120 ? `${i + 1} · ${formatSegment(seg)}` : String(i + 1)}
                  </text>
                )}
              </g>
            );
          })}

        {hasBand && <path className="band series-2" d={bandPath} />}
        <path className="line series-2" d={targetPath} />
        <path className="line series-1" d={trackPath} />
        {timeline.map((item) => (
          <circle
            key={item.index}
            className={`marker series-1${item.index === activeIndex ? ' active' : ''}${item.entry.pinned ? ' pinned' : ''}`}
            cx={x(item.startSec)}
            cy={y(item.entry.effectiveBpm)}
            r={item.index === activeIndex || item.entry.pinned ? 5 : 4}
          />
        ))}

        {hovered && (
          <line
            className="crosshair"
            x1={x(hoverMid)}
            x2={x(hoverMid)}
            y1={MARGIN.top}
            y2={HEIGHT - MARGIN.bottom}
          />
        )}
        {playheadSec !== undefined && (
          <line
            className="playhead"
            x1={x(playheadSec)}
            x2={x(playheadSec)}
            y1={MARGIN.top - 12}
            y2={HEIGHT - MARGIN.bottom}
          />
        )}
        <rect
          className="hit"
          x={MARGIN.left}
          y={MARGIN.top}
          width={innerW}
          height={innerH}
          onPointerMove={onPointer}
          onPointerLeave={() => setHover(undefined)}
          onClick={() => hover !== undefined && onSelect(hover)}
        />
      </svg>
      {hovered && (
        <div className="tooltip" style={{ left: tooltipLeft }} aria-live="polite">
          <div className="tooltip-time">
            {formatClock(hovered.startSec)} · pista {hovered.index + 1}
          </div>
          <div className="tooltip-row">
            <span className="line-key series-1" aria-hidden="true" />
            <strong>{Number(hovered.entry.effectiveBpm.toFixed(1))} BPM</strong>
            <span className="muted"> {hovered.entry.track.title}</span>
          </div>
          <div className="tooltip-row">
            <span className="line-key series-2" aria-hidden="true" />
            <strong>{Number(hoverTarget.toFixed(1))} BPM</strong>
            <span className="muted"> objetivo</span>
          </div>
        </div>
      )}
    </figure>
  );
}

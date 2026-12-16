import { useState } from 'preact/hooks';
import { fmtCompactNum, fmtNum } from './Field.js';

export interface DualSeriesPoint {
  label: string;
  primary: number;
  secondary: number;
}

export function LineAreaChart(props: {
  title: string;
  points: DualSeriesPoint[];
  primaryLabel: string;
  secondaryLabel: string;
  locale?: string;
  formatY?: (n: number) => string;
  emptyText?: string;
  compactUnits?: { k: string; m: string };
}) {
  const pts = props.points;
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 680;
  const H = 228;
  const padL = 78;
  const padR = 18;
  const padT = 18;
  const padB = 34;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const hasNonZero = pts.some((p) => p.primary !== 0 || p.secondary !== 0);
  const maxVal = Math.max(1, ...pts.map((p) => Math.max(p.primary, p.secondary, 0)));
  const minVal = Math.min(0, ...pts.map((p) => Math.min(p.primary, p.secondary, 0)));
  const span = Math.max(1, maxVal - minVal);

  const xAt = (idx: number) =>
    pts.length <= 1 ? padL + innerW / 2 : padL + (idx / (pts.length - 1)) * innerW;
  const yAt = (val: number) => padT + ((maxVal - val) / span) * innerH;

  const primaryPath = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(p.primary).toFixed(1)}`)
    .join(' ');
  const baselineY = yAt(0);
  const primaryArea =
    pts.length > 0
      ? `${primaryPath} L ${xAt(pts.length - 1).toFixed(1)} ${baselineY.toFixed(1)} L ${xAt(0).toFixed(1)} ${baselineY.toFixed(1)} Z`
      : '';
  const secondaryPath = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(p.secondary).toFixed(1)}`)
    .join(' ');

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(minVal + span * t));
  const formatTick =
    props.formatY ??
    ((n: number) => fmtCompactNum(n, props.locale, props.compactUnits));

  const xStep = Math.max(1, Math.ceil(pts.length / 6));
  const activeIdx = hoverIdx !== null && pts[hoverIdx] ? hoverIdx : pts.length - 1;
  const activePoint = pts[activeIdx] ?? null;
  const bandW = pts.length > 0 ? Math.max(12, innerW / pts.length) : innerW;

  return (
    <div class="card stack-sm">
      <div class="row-between">
        <strong>{props.title}</strong>
        <div class="row-wrap muted">
          <span class="row-inline">
            <span class="chart-legend-dot chart-legend-primary" />
            <span>{props.primaryLabel}</span>
          </span>
          <span class="row-inline">
            <span class="chart-legend-dot chart-legend-secondary" />
            <span>{props.secondaryLabel}</span>
          </span>
        </div>
      </div>

      {!hasNonZero && props.emptyText ? (
        <div class="empty-box">{props.emptyText}</div>
      ) : (
        <div class="chart-wrap">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            class="chart-svg chart-svg-ltr"
            role="img"
            aria-label={props.title}
            onMouseLeave={() => setHoverIdx(null)}
          >
            {ticks.map((tv) => {
              const y = yAt(tv);
              return (
                <g key={tv}>
                  <line x1={padL} y1={y} x2={W - padR} y2={y} class="chart-grid-line" />
                  <text x={padL - 8} y={y + 4} text-anchor="end" class="chart-axis-text">
                    {formatTick(tv)}
                  </text>
                </g>
              );
            })}
            {pts.length > 0 && primaryArea && <path d={primaryArea} class="chart-area-primary" />}
            {pts.length > 0 && <path d={secondaryPath} class="chart-line-secondary" />}
            {pts.length > 0 && <path d={primaryPath} class="chart-line-primary" />}

            {activePoint && (
              <g>
                <line
                  x1={xAt(activeIdx)}
                  y1={padT}
                  x2={xAt(activeIdx)}
                  y2={H - padB}
                  class="chart-grid-line"
                />
                <circle
                  cx={xAt(activeIdx)}
                  cy={yAt(activePoint.primary)}
                  r={4.2}
                  class="chart-dot-primary"
                />
                <circle
                  cx={xAt(activeIdx)}
                  cy={yAt(activePoint.secondary)}
                  r={4.2}
                  class="chart-dot-secondary"
                />
              </g>
            )}

            {pts.map((p, i) => {
              const cx = xAt(i);
              return (
                <g key={`band-${p.label}-${i}`}>
                  <rect
                    x={Math.max(padL, cx - bandW / 2)}
                    y={padT}
                    width={bandW}
                    height={innerH}
                    class="chart-hover-band"
                    onMouseEnter={() => setHoverIdx(i)}
                  >
                    <title>{`${p.label}: ${fmtNum(p.primary, props.locale)} / ${fmtNum(p.secondary, props.locale)}`}</title>
                  </rect>
                  {(i % xStep === 0 || i === pts.length - 1) && (
                    <text x={cx} y={H - 10} text-anchor="middle" class="chart-axis-text">
                      {p.label.slice(5)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {activePoint && (
            <div class="chart-hover-readout num">
              <strong>{activePoint.label}</strong>
              <span>
                {props.primaryLabel}: {fmtNum(activePoint.primary, props.locale)}
              </span>
              <span>
                {props.secondaryLabel}: {fmtNum(activePoint.secondary, props.locale)}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function BarSeriesChart(props: {
  title: string;
  points: DualSeriesPoint[];
  primaryLabel: string;
  secondaryLabel: string;
  locale?: string;
  emptyText?: string;
  compactUnits?: { k: string; m: string };
}) {
  const pts = props.points;
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 680;
  const H = 228;
  const padL = 62;
  const padR = 18;
  const padT = 18;
  const padB = 34;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const hasNonZero = pts.some((p) => p.primary !== 0 || p.secondary !== 0);
  const maxVal = Math.max(1, ...pts.map((p) => Math.max(p.primary, p.secondary, 0)));
  const groupW = pts.length > 0 ? innerW / pts.length : innerW;
  const barW = Math.max(3, Math.min(13, groupW * 0.34));
  const yAt = (val: number) => padT + innerH - (Math.max(0, val) / maxVal) * innerH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(maxVal * t));
  const xStep = Math.max(1, Math.ceil(pts.length / 6));
  const activeIdx = hoverIdx !== null && pts[hoverIdx] ? hoverIdx : pts.length - 1;
  const activePoint = pts[activeIdx] ?? null;

  return (
    <div class="card stack-sm">
      <div class="row-between">
        <strong>{props.title}</strong>
        <div class="row-wrap muted">
          <span class="row-inline">
            <span class="chart-legend-dot chart-legend-primary" />
            <span>{props.primaryLabel}</span>
          </span>
          <span class="row-inline">
            <span class="chart-legend-dot chart-legend-secondary" />
            <span>{props.secondaryLabel}</span>
          </span>
        </div>
      </div>

      {!hasNonZero && props.emptyText ? (
        <div class="empty-box">{props.emptyText}</div>
      ) : (
        <div class="chart-wrap">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            class="chart-svg chart-svg-ltr"
            role="img"
            aria-label={props.title}
            onMouseLeave={() => setHoverIdx(null)}
          >
            {ticks.map((tv) => {
              const y = yAt(tv);
              return (
                <g key={tv}>
                  <line x1={padL} y1={y} x2={W - padR} y2={y} class="chart-grid-line" />
                  <text x={padL - 8} y={y + 4} text-anchor="end" class="chart-axis-text">
                    {fmtCompactNum(tv, props.locale, props.compactUnits)}
                  </text>
                </g>
              );
            })}
            {pts.map((p, i) => {
              const cx = padL + i * groupW + groupW / 2;
              const y1 = yAt(p.primary);
              const y2 = yAt(p.secondary);
              return (
                <g key={`${p.label}-${i}`}>
                  <rect
                    x={padL + i * groupW}
                    y={padT}
                    width={groupW}
                    height={innerH}
                    class="chart-hover-band"
                    onMouseEnter={() => setHoverIdx(i)}
                  >
                    <title>{`${p.label}: ${fmtNum(p.primary, props.locale)} / ${fmtNum(p.secondary, props.locale)}`}</title>
                  </rect>
                  <rect
                    x={cx - barW - 1}
                    y={y1}
                    width={barW}
                    height={Math.max(1, padT + innerH - y1)}
                    rx={2}
                    class="chart-bar-dark"
                  />
                  <rect
                    x={cx + 1}
                    y={y2}
                    width={barW}
                    height={Math.max(1, padT + innerH - y2)}
                    rx={2}
                    class="chart-bar-muted"
                  />
                  {(i % xStep === 0 || i === pts.length - 1) && (
                    <text x={cx} y={H - 10} text-anchor="middle" class="chart-axis-text">
                      {p.label.slice(5)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {activePoint && (
            <div class="chart-hover-readout num">
              <strong>{activePoint.label}</strong>
              <span>
                {props.primaryLabel}: {fmtNum(activePoint.primary, props.locale)}
              </span>
              <span>
                {props.secondaryLabel}: {fmtNum(activePoint.secondary, props.locale)}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function SvgProgressBar(props: {
  percent: number;
  label?: string;
  tone?: 'accent' | 'ok' | 'warn' | 'danger';
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(props.percent)));
  const toneClass =
    props.tone === 'ok'
      ? 'progress-rect-ok'
      : props.tone === 'warn'
        ? 'progress-rect-warn'
        : props.tone === 'danger'
          ? 'progress-rect-danger'
          : clamped >= 90
            ? 'progress-rect-danger'
            : clamped >= 75
              ? 'progress-rect-warn'
              : 'progress-rect';
  return (
    <svg
      viewBox="0 0 100 8"
      preserveAspectRatio="none"
      class="progress-svg"
      role="img"
      aria-label={props.label ?? `${clamped}%`}
    >
      <rect x="0" y="0" width={clamped} height="8" class={toneClass} />
    </svg>
  );
}

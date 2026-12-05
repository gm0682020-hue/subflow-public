import { fmtNum } from './Field.js';

export interface DualSeriesPoint {
  label: string;
  primary: number;
  secondary?: number;
}

export function LineAreaChart(props: {
  points: DualSeriesPoint[];
  primaryLabel: string;
  secondaryLabel?: string;
  locale?: string;
  emptyLabel: string;
}) {
  if (!props.points.length) {
    return <p class="muted">{props.emptyLabel}</p>;
  }

  const W = 620;
  const H = 170;
  const padL = 56;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = props.points.flatMap((p) =>
    p.secondary !== undefined ? [p.primary, p.secondary] : [p.primary],
  );
  const maxVal = Math.max(1, ...vals);
  const count = props.points.length;

  const xAt = (idx: number) =>
    count === 1 ? padL + plotW / 2 : padL + (idx / (count - 1)) * plotW;
  const yAt = (v: number) => padT + plotH - (Math.max(0, v) / maxVal) * plotH;

  const primaryPath = props.points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${xAt(idx).toFixed(1)} ${yAt(p.primary).toFixed(1)}`)
    .join(' ');

  const hasSecondary = props.points.some((p) => p.secondary !== undefined);
  const secondaryPath = hasSecondary
    ? props.points
        .map(
          (p, idx) =>
            `${idx === 0 ? 'M' : 'L'} ${xAt(idx).toFixed(1)} ${yAt(p.secondary ?? 0).toFixed(1)}`,
        )
        .join(' ')
    : '';

  const tickStep = Math.max(1, Math.ceil(count / 6));

  return (
    <div class="stack-xs">
      <div class="row-wrap muted">
        <span>— {props.primaryLabel}</span>
        {props.secondaryLabel && hasSecondary && <span>-- {props.secondaryLabel}</span>}
      </div>
      <div class="chart-wrap">
        <svg class="chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.primaryLabel}>
          {[0, 0.5, 1].map((frac) => {
            const y = padT + plotH * (1 - frac);
            const val = Math.round(maxVal * frac);
            return (
              <g key={frac}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} class="chart-grid-line" />
                <text x={padL - 6} y={y + 3} text-anchor="end" class="chart-axis-text">
                  {fmtNum(val, props.locale)}
                </text>
              </g>
            );
          })}
          {hasSecondary && <path d={secondaryPath} class="chart-line-secondary" />}
          <path d={primaryPath} class="chart-line-primary" />
          {props.points.map((p, idx) => (
            <g key={p.label + idx}>
              <circle cx={xAt(idx)} cy={yAt(p.primary)} r={2.4} class="chart-bar-dark">
                <title>{`${p.label}: ${fmtNum(p.primary, props.locale)}`}</title>
              </circle>
              {idx % tickStep === 0 && (
                <text x={xAt(idx)} y={H - 6} text-anchor="middle" class="chart-axis-text">
                  {p.label.slice(5)}
                </text>
              )}
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}

export function BarSeriesChart(props: {
  points: DualSeriesPoint[];
  primaryLabel: string;
  secondaryLabel?: string;
  locale?: string;
  emptyLabel: string;
}) {
  if (!props.points.length) {
    return <p class="muted">{props.emptyLabel}</p>;
  }

  const W = 620;
  const H = 170;
  const padL = 48;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = props.points.flatMap((p) =>
    p.secondary !== undefined ? [p.primary, p.secondary] : [p.primary],
  );
  const maxVal = Math.max(1, ...vals);
  const count = props.points.length;
  const slotW = plotW / count;
  const hasSecondary = props.points.some((p) => p.secondary !== undefined);
  const barW = hasSecondary ? Math.max(3, slotW * 0.34) : Math.max(4, slotW * 0.62);
  const tickStep = Math.max(1, Math.ceil(count / 6));

  return (
    <div class="stack-xs">
      <div class="row-wrap muted">
        <span>■ {props.primaryLabel}</span>
        {props.secondaryLabel && hasSecondary && <span>▪ {props.secondaryLabel}</span>}
      </div>
      <div class="chart-wrap">
        <svg class="chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.primaryLabel}>
          {[0, 0.5, 1].map((frac) => {
            const y = padT + plotH * (1 - frac);
            const val = Math.round(maxVal * frac);
            return (
              <g key={frac}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} class="chart-grid-line" />
                <text x={padL - 6} y={y + 3} text-anchor="end" class="chart-axis-text">
                  {fmtNum(val, props.locale)}
                </text>
              </g>
            );
          })}
          {props.points.map((p, idx) => {
            const baseX = padL + idx * slotW + (slotW - (hasSecondary ? barW * 2 + 2 : barW)) / 2;
            const h1 = (Math.max(0, p.primary) / maxVal) * plotH;
            const y1 = padT + plotH - h1;
            const h2 = p.secondary !== undefined ? (Math.max(0, p.secondary) / maxVal) * plotH : 0;
            const y2 = padT + plotH - h2;
            return (
              <g key={p.label + idx}>
                <rect x={baseX} y={y1} width={barW} height={Math.max(1, h1)} class="chart-bar-dark">
                  <title>{`${p.label}: ${fmtNum(p.primary, props.locale)}`}</title>
                </rect>
                {hasSecondary && (
                  <rect
                    x={baseX + barW + 2}
                    y={y2}
                    width={barW}
                    height={Math.max(1, h2)}
                    class="chart-bar-muted"
                  >
                    <title>{`${p.label} (${props.secondaryLabel ?? ''}): ${fmtNum(p.secondary ?? 0, props.locale)}`}</title>
                  </rect>
                )}
                {idx % tickStep === 0 && (
                  <text x={baseX + barW / 2} y={H - 6} text-anchor="middle" class="chart-axis-text">
                    {p.label.slice(5)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function SvgProgressBar(props: { percent: number; label?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(props.percent)));
  return (
    <svg class="progress-svg" viewBox="0 0 100 6" preserveAspectRatio="none" role="img" aria-label={props.label ?? `${pct}%`}>
      <rect x="0" y="0" width={pct} height="6" rx="3" class="progress-rect" />
    </svg>
  );
}

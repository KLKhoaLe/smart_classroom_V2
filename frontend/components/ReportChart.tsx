'use client';

import { useState } from 'react';
import { CHART_METRICS, chartSlots, formatNumber, type ReportView } from '../lib/reports';

const W = 760, H = 240, L = 52, R = 14, T = 22, B = 30, COLOR = '#257de0';

export default function ReportChart({ view }: { view: ReportView }) {
  const [metric, setMetric] = useState<(typeof CHART_METRICS)[number]>(CHART_METRICS[0]);
  const [hover, setHover] = useState<number | null>(null);
  const slots = chartSlots(view, metric.key);
  const threshold = metric.threshold ? view.policy?.config[metric.threshold] ?? null : null;
  const values = slots.flatMap(s => s.value === null ? [] : [s.value]);
  const bars = metric.key === 'kwh';
  const all = threshold === null ? values : [...values, threshold];
  const pad = Math.max((Math.max(...all) - Math.min(...all)) * 0.15, bars ? 0.001 : 1);
  const min = bars ? 0 : Math.max(0, Math.min(...all) - pad), max = Math.max(...all) + pad;
  const slot = (W - L - R) / slots.length;
  const x = (i: number) => L + slot * (i + 0.5);
  const y = (v: number) => T + (1 - (v - min) / (max - min)) * (H - T - B);
  // A slot without data breaks the line instead of being drawn as a value.
  const path = slots.map((s, i) => s.value === null ? '' : `${i && slots[i - 1].value !== null ? 'L' : 'M'}${x(i).toFixed(1)},${y(s.value).toFixed(1)}`).join('');
  const every = view.type === 'DAILY' ? 3 : 1;
  const describe = (i: number) => `${slots[i].label} · ${slots[i].value === null ? 'không có dữ liệu' : `${metric.label} ${formatNumber(slots[i].value, metric.digits)} ${metric.unit}`}`;
  const barWidth = Math.min(24, slot - 4);

  return <figure className="forecast-chart report-chart">
    <div className="scenario-bar" role="group" aria-label="Chọn thông số">
      {CHART_METRICS.map(m => <button key={m.key} className={'chip' + (m.key === metric.key ? ' active' : '')} aria-pressed={m.key === metric.key}
        onClick={() => { setMetric(m); setHover(null); }}>{m.label} ({m.unit})</button>)}
    </div>
    <div className="chart-scroll">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${metric.label} ${view.type === 'DAILY' ? 'theo giờ' : 'theo ngày'}`} onMouseLeave={() => setHover(null)}>
        {[0, 1, 2, 3].map(i => { const v = min + (max - min) * i / 3; return <g key={i}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" />
          <text x={L - 8} y={y(v) + 4} textAnchor="end" className="axis">{formatNumber(v, metric.digits)}</text>
        </g>; })}
        {slots.map((s, i) => i % every === 0 && <text key={i} x={x(i)} y={H - 8} textAnchor="middle" className="axis">{s.label}</text>)}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="crosshair" />}
        {threshold !== null && <g>
          <line x1={L} x2={W - R} y1={y(threshold)} y2={y(threshold)} className="threshold" />
          <text x={W - R} y={y(threshold) - 6} textAnchor="end" className="axis">{metric.threshold_label} {formatNumber(threshold)} {metric.unit}</text>
        </g>}
        {bars ? slots.map((s, i) => { if (!s.value) return null; const top = y(s.value), h = H - B - top, r = Math.min(4, h), l = x(i) - barWidth / 2;
          return <path key={i} fill={COLOR} d={`M${l},${H - B}V${top + r}q0,${-r} ${r},${-r}H${l + barWidth - r}q${r},0 ${r},${r}V${H - B}Z`} />; })
          : <><path d={path} fill="none" stroke={COLOR} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {slots.map((s, i) => s.value !== null && <circle key={i} cx={x(i)} cy={y(s.value)} r={hover === i ? 5 : 4} fill={COLOR} stroke="#fff" strokeWidth={2} />)}</>}
        {slots.map((_, i) => <rect key={i} x={x(i) - slot / 2} y={T} width={slot} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)}><title>{describe(i)}</title></rect>)}
      </svg>
    </div>
    <p className="chart-tooltip" aria-live="polite">{hover === null ? 'Rê chuột lên biểu đồ để xem giá trị.' : describe(hover)}</p>
    <details className="chart-table"><summary>Xem dạng bảng</summary>
      <div className="table-scroll"><table>
        <thead><tr><th>{view.type === 'DAILY' ? 'Giờ' : 'Ngày'}</th>{CHART_METRICS.map(m => <th key={m.key}>{m.label} ({m.unit})</th>)}</tr></thead>
        <tbody>{slots.map((s, i) => CHART_METRICS.some(m => chartSlots(view, m.key)[i].value !== null) && <tr key={s.label}><td>{s.label}</td>
          {CHART_METRICS.map(m => <td key={m.key}>{formatNumber(chartSlots(view, m.key)[i].value, m.digits)}</td>)}</tr>)}</tbody>
      </table></div>
    </details>
  </figure>;
}

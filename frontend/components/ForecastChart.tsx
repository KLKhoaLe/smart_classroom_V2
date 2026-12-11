'use client';

import { useState } from 'react';
import type { ChartModel, ChartPoint } from '../lib/ai';

const W = 640, H = 230, L = 40, R = 118, T = 16, B = 30;
const OUTDOOR = '#257de0', INDOOR = '#f47230';

export default function ForecastChart({ model }: { model: ChartModel }) {
  const [hover, setHover] = useState<ChartPoint | null>(null);
  const x = (v: number) => L + (Math.max(0, v) / model.xMax) * (W - L - R);
  const y = (v: number) => T + (1 - (v - model.yMin) / (model.yMax - model.yMin || 1)) * (H - T - B);
  const path = (pts: ChartPoint[]) => pts.filter(p => p.x >= 0).sort((a, b) => a.x - b.x)
    .map((p, i) => `${i ? 'L' : 'M'}${x(p.x).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ');
  const step = model.yMax - model.yMin > 8 ? 2 : 1;
  const ticks: number[] = [];
  for (let v = Math.ceil(model.yMin / step) * step; v <= model.yMax; v += step) ticks.push(v);
  const visible = (pts: ChartPoint[]) => pts.filter(p => p.x >= 0 && p.x <= model.xMax).sort((a, b) => a.x - b.x);
  const outdoor = visible(model.outdoor), indoor = visible(model.indoor);
  const last = (pts: ChartPoint[]) => pts[pts.length - 1];
  const series = [
    { name: 'Ngoài trời (dự báo)', color: OUTDOOR, pts: outdoor, dash: undefined },
    { name: 'Trong phòng (AI dự đoán)', color: INDOOR, pts: indoor, dash: '6 4' }
  ].filter(s => s.pts.length);
  // Keep the two end labels apart.
  const endY = series.map(s => y(last(s.pts).y));
  if (endY.length === 2 && Math.abs(endY[0] - endY[1]) < 14) {
    const mid = (endY[0] + endY[1]) / 2, up = endY[0] <= endY[1] ? -1 : 1;
    endY[0] = mid + up * 7; endY[1] = mid - up * 7;
  }

  return <figure className="forecast-chart">
    <figcaption className="chart-legend">
      {series.map(s => <span key={s.name}><i style={{ background: s.color }} className={s.dash ? 'dashed' : ''} />{s.name}</span>)}
      {model.markers.length > 0 && <span><i className="marker-key" />Thời điểm AI đề xuất hành động</span>}
    </figcaption>
    <div className="chart-scroll">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Nhiệt độ ngoài trời dự báo và nhiệt độ trong phòng AI dự đoán trong vài giờ tới">
        {ticks.map(v => <g key={v}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" />
          <text x={L - 8} y={y(v) + 4} textAnchor="end" className="axis">{v}°</text>
        </g>)}
        {Array.from({ length: model.xMax + 1 }, (_, h) => <text key={h} x={x(h)} y={H - 8} textAnchor="middle" className="axis">{h === 0 ? 'Bây giờ' : `+${h}h`}</text>)}
        {model.threshold !== null && model.threshold <= model.yMax && <g>
          <line x1={L} x2={W - R} y1={y(model.threshold)} y2={y(model.threshold)} className="threshold" />
          <text x={W - R + 6} y={y(model.threshold) + 4} className="axis">Nắng nóng {model.threshold}°</text>
        </g>}
        {model.markers.map((m, i) => <g key={i} className="action-marker">
          <line x1={x(m.x)} x2={x(m.x)} y1={T} y2={H - B} />
          <rect x={x(m.x) - 4} y={T - 4} width={8} height={8} rx={2} />
          <title>{m.label}</title>
        </g>)}
        {series.map((s, i) => <g key={s.name}>
          <path d={path(s.pts)} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray={s.dash} strokeLinejoin="round" strokeLinecap="round" />
          {s.pts.map((p, j) => <g key={j}>
            <circle cx={x(p.x)} cy={y(p.y)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />
            <circle cx={x(p.x)} cy={y(p.y)} r={11} fill="transparent" onMouseEnter={() => setHover(p)} onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(p)} onBlur={() => setHover(null)} tabIndex={0}><title>{p.label}</title></circle>
          </g>)}
          <text x={x(last(s.pts).x) + 9} y={endY[i] + 4} className="end-label">{last(s.pts).y}°C</text>
        </g>)}
        {hover && <g pointerEvents="none">
          <line x1={x(hover.x)} x2={x(hover.x)} y1={T} y2={H - B} className="crosshair" />
        </g>}
      </svg>
    </div>
    <p className="chart-tooltip" aria-live="polite">{hover ? hover.label : 'Rê chuột lên điểm để xem giá trị.'}</p>
    <details className="chart-table"><summary>Xem dạng bảng</summary>
      <div className="table-scroll"><table>
        <thead><tr><th>Mốc</th><th>Chuỗi</th><th>Nhiệt độ</th></tr></thead>
        <tbody>{series.flatMap(s => s.pts.map((p, j) => <tr key={s.name + j}><td>{p.x === 0 ? 'Bây giờ' : `+${p.x.toFixed(1)} giờ`}</td><td>{s.name}</td><td>{p.y}°C</td></tr>))}</tbody>
      </table></div>
    </details>
  </figure>;
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import ForecastChart from './ForecastChart';
import { aiRequest, buildChart, describeCommand, describeStart, SCENARIOS, type ForecastResponse } from '../lib/ai';
import { formatTime } from '../lib/dashboard';

const RISK_LABEL: Record<string, string> = { HEAT: '☀ Nắng nóng', RAIN: '☂ Mưa', HUMID: '💧 Ẩm cao', COLD: '❄ Lạnh', NONE: '✓ Ổn định' };
const LEVEL_LABEL: Record<string, string> = { HIGH: 'cao', MEDIUM: 'trung bình', LOW: 'thấp' };

export default function AiForecastPanel({ room }: { room: string }) {
  const [data, setData] = useState<ForecastResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'' | 'run' | 'scenario'>('');

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setData(await aiRequest<ForecastResponse>('forecast/' + encodeURIComponent(room), { signal }));
      setError('');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    }
  }, [room]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = setInterval(() => void load(), 20_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [load]);

  async function run() {
    setBusy('run');
    try { setData(await aiRequest<ForecastResponse>(`forecast/${encodeURIComponent(room)}/run`, { method: 'POST', body: {} })); setError(''); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }

  async function switchScenario(mode: string) {
    setBusy('scenario');
    try { await aiRequest('weather/scenario', { method: 'POST', body: { mode } }); await load(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }

  const insight = data?.insight;
  const weather = data?.weather;
  const chart = data ? buildChart(data) : null;
  const outlook = weather?.outlook;

  return <section className="panel ai-panel">
    <div className="section-heading">
      <div>
        <span className="ai-badge">AI</span>
        <h2>Dự báo thời tiết &amp; điều chỉnh trước</h2>
        <p>AI dự đoán nhiệt độ phòng 3 giờ tới từ dự báo ngoài trời và hành động trước khi trời nóng hoặc mưa.</p>
      </div>
      <button className="button primary" onClick={() => void run()} disabled={busy !== '' || !data?.forecast_enabled}
        title={data && !data.forecast_enabled ? 'Backend chưa cấu hình N8N_FORECAST_WEBHOOK_URL' : undefined}>
        {busy === 'run' ? 'AI đang phân tích…' : '✦ Phân tích ngay'}
      </button>
    </div>

    <div className="scenario-bar" role="group" aria-label="Kịch bản thời tiết">
      <small>Thời tiết ngoài trời</small>
      {SCENARIOS.map(s => <button key={s.mode} className={'chip' + (data?.scenario === s.mode ? ' active' : '')}
        aria-pressed={data?.scenario === s.mode} disabled={busy !== ''} onClick={() => void switchScenario(s.mode)}>{s.label}</button>)}
    </div>
    {data?.scenario && data.scenario !== 'live' && <p className="scenario-note">Đang dùng thời tiết mô phỏng để demo. Đổi về “Thời tiết thật” sau khi trình bày.</p>}

    {error && <div className="alert" role="status">{error}</div>}
    {!data && !error && <div className="empty">Đang tải dự báo…</div>}

    {weather && <div className="outdoor-now">
      <div><small>Ngoài trời</small><strong>{weather.temperature ?? '—'}°C</strong><span>{weather.label ?? (weather.source === 'unavailable' ? 'Không lấy được thời tiết' : '')}</span></div>
      <div><small>Đỉnh nhiệt 3 giờ tới</small><strong>{outlook?.peak_temperature ?? '—'}°C</strong><span>{outlook?.peak_at ? 'lúc ' + new Date(outlook.peak_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : ''}</span></div>
      <div><small>Khả năng mưa 2 giờ tới</small><strong>{outlook?.max_rain_probability ?? '—'}%</strong><span>{outlook?.rain_risk ? 'Sắp mưa' : 'Không đáng kể'}</span></div>
      <div><small>Trong phòng</small><strong>{data?.indoor?.temperature ?? '—'}°C</strong><span>{data?.indoor ? `${data.indoor.occupancy_count} người · ẩm ${data.indoor.humidity}%` : 'Chưa có dữ liệu'}</span></div>
    </div>}

    {chart ? <ForecastChart model={chart} /> : data && <div className="empty">Chưa có dữ liệu dự báo để vẽ biểu đồ.</div>}

    {insight ? <div className="insight">
      <div className="insight-meta">
        <span className={'pill ' + (insight.source === 'AI' ? 'ai' : 'muted')}>{insight.source === 'AI' ? `AI · ${insight.model ?? ''}` : 'Quy tắc dự phòng'}</span>
        {insight.confidence !== null && insight.source === 'AI' && <span className="pill">Độ tin cậy {Math.round(insight.confidence * 100)}%</span>}
        {insight.fallback_reason && <span className="pill muted">Lý do dùng quy tắc: {insight.fallback_reason}</span>}
        <small>Phân tích lúc {formatTime(insight.created_at)}</small>
      </div>
      <p className="insight-summary">{insight.summary}</p>
      <div className="risk-row">{insight.risks.map((r, i) => <span key={i} className={'risk risk-' + r.level.toLowerCase()} title={r.detail}>
        {RISK_LABEL[r.type] ?? r.type} · {LEVEL_LABEL[r.level] ?? r.level}</span>)}</div>
      {insight.recommendations.length > 0 && <ol className="plan">
        {insight.recommendations.map((r, i) => <li key={i}>
          <b>{describeStart(r.start_in_minutes)}</b><span>{describeCommand(r)}</span><small>{r.reason}</small>
        </li>)}
      </ol>}
      {insight.proposal && <p className="note">Đề xuất cần làm trong 30 phút đã chuyển cho bộ quyết định WF02 (hết hạn {formatTime(insight.proposal.expires_at)}). WF02 chỉ áp dụng trong vùng policy cho phép.</p>}
    </div> : data && <div className="empty">Chưa có phân tích AI. Bấm “Phân tích ngay”{data.forecast_enabled ? '' : ' (cần cấu hình N8N_FORECAST_WEBHOOK_URL ở backend)'}.</div>}
  </section>;
}

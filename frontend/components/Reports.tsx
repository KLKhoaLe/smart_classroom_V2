'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { DEVICE_NAMES } from '../lib/ai';
import { compare, formatDuration, formatNumber, formatPeriod, INCIDENT_NAMES, reportRequest, samePolicy, shiftDay, THRESHOLDS,
  type Insight, type PolicyVersion, type ReportListItem, type ReportType, type ReportView } from '../lib/reports';
import ReportChart from './ReportChart';

const STATUS: Record<string, string> = { DRAFT: 'Chờ duyệt', APPROVED: 'Đã duyệt', REJECTED: 'Đã từ chối' };
const STATUS_CLASS: Record<string, string> = { DRAFT: 'risk-medium', APPROVED: 'risk-low', REJECTED: 'risk-high' };
const time = (iso: string) => new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
const threshold = (key: string) => THRESHOLDS.find(t => t.key === key) ?? { key, label: key, unit: '' };

export default function Reports() {
  const [rooms, setRooms] = useState<{ code: string; name: string }[]>([]);
  const [room, setRoom] = useState('');
  const [type, setType] = useState<ReportType>('DAILY');
  const [date, setDate] = useState('');
  const [view, setView] = useState<ReportView | null>(null);
  const [history, setHistory] = useState<ReportListItem[]>([]);
  const [busy, setBusy] = useState<'load' | 'ai' | 'save' | null>('load');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const latest = useRef(0);

  useEffect(() => { void (async () => {
    try {
      const r = await fetch('/api/backend/rooms', { cache: 'no-store' });
      const list = await r.json();
      if (!r.ok || !Array.isArray(list)) throw new Error(list?.error ?? 'Không tải được danh sách phòng.');
      setRooms(list); setRoom(list[0]?.code ?? '');
      if (!list.length) setBusy(null);
    } catch (e) { setError((e as Error).message); setBusy(null); }
  })(); }, []);

  const load = useCallback(async () => {
    if (!room) return;
    const id = ++latest.current;
    setBusy('load'); setError(''); setMessage('');
    try {
      const [next, items] = await Promise.all([reportRequest<ReportView>(room, `?type=${type}${date ? '&date=' + date : ''}`), reportRequest<ReportListItem[]>(room, '/history')]);
      if (id !== latest.current) return; // a newer selection is already loading
      setView(next); setHistory(items);
    } catch (e) { if (id === latest.current) { setError((e as Error).message); setView(null); } }
    finally { if (id === latest.current) setBusy(null); }
  }, [room, type, date]);
  useEffect(() => { void load(); }, [load]);

  async function act(kind: 'ai' | 'save', done: string, fn: () => Promise<Partial<ReportView>>) {
    setBusy(kind); setError(''); setMessage('');
    try {
      const next = await fn();
      setView(v => v && { ...v, ...next }); setMessage(done);
      setHistory(await reportRequest<ReportListItem[]>(room, '/history'));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  }
  const analyze = () => view && act('ai', '', () => reportRequest<ReportView>(room, '/run', { type, date: view.first_day }));
  const decide = (status: 'APPROVED' | 'REJECTED') => view?.report && act('save',
    status === 'APPROVED' ? 'Đã áp dụng ngưỡng mới. Hệ thống dùng ngay từ lượt cảm biến tiếp theo.' : 'Đã từ chối. Ngưỡng của phòng không thay đổi.',
    () => reportRequest<ReportView>(room, '/decision', { report_id: view.report!.id, status }));
  const rollback = (v: PolicyVersion) => { if (window.confirm(`Dùng lại các ngưỡng của phiên bản ${v.version}?`)) void act('save', `Đã quay lại ngưỡng của phiên bản ${v.version}.`,
    () => reportRequest<ReportView>(room, '/rollback', { version: v.version })); };

  const days = type === 'DAILY' ? 1 : 7, today = new Date().toLocaleDateString('sv-SE');
  const m = view?.metrics, p = view?.previous, empty = m?.data_quality === 'EMPTY';
  const stats = m ? [
    { name: 'Nhiệt độ trung bình', value: m.avg_temperature, before: p?.avg_temperature, unit: '°C', digits: 1 },
    { name: 'Độ ẩm trung bình', value: m.avg_humidity, before: p?.avg_humidity, unit: '%', digits: 0 },
    { name: 'CO₂ trung bình', value: m.avg_co2_ppm, before: p?.avg_co2_ppm, unit: 'ppm', digits: 0 },
    { name: 'Điện năng ước tính', value: m.estimated_kwh, before: p?.estimated_kwh, unit: 'kWh', digits: 2 }
  ] : [];
  const longest = m ? Math.max(1, ...Object.values(m.device_on_seconds)) : 1;
  const ai = m?.decision_counts.AI ?? 0, rule = m?.decision_counts.RULE ?? 0;
  const commands = m ? Object.values(m.command_counts).reduce((a, b) => a + b, 0) : 0;

  return <>
    <div className="heading">
      <div><div className="eyebrow">THỐNG KÊ & TỔNG HỢP</div><h1>Báo cáo</h1><p>Xem phòng vận hành ra sao, AI nhận xét gì và duyệt điều chỉnh ngưỡng.</p></div>
      <button className="button" disabled={!!busy} onClick={() => void load()}>Làm mới</button>
    </div>

    <section className="panel report-toolbar" aria-label="Chọn kỳ báo cáo">
      <label>Phòng<select value={room} disabled={!!busy} onChange={e => setRoom(e.target.value)}>{rooms.map(r => <option key={r.code} value={r.code}>{r.code} · {r.name}</option>)}</select></label>
      <div><span>Loại báo cáo</span><div className="report-group">
        {(['DAILY', 'WEEKLY'] as const).map(t => <button key={t} className={'button' + (t === type ? ' primary' : '')} aria-pressed={t === type} disabled={!!busy} onClick={() => setType(t)}>{t === 'DAILY' ? 'Ngày' : 'Tuần'}</button>)}
      </div></div>
      <div><span>{type === 'DAILY' ? 'Ngày' : 'Tuần có ngày'}</span><div className="report-group">
        <button className="button" aria-label="Kỳ trước" disabled={!view || !!busy} onClick={() => view && setDate(shiftDay(view.first_day, -days))}>‹</button>
        <input type="date" aria-label="Chọn ngày" max={today} disabled={!!busy} value={date || view?.first_day || ''} onChange={e => e.target.value && setDate(e.target.value)} />
        <button className="button" aria-label="Kỳ sau" disabled={!view || !!busy || view.last_day >= today} onClick={() => view && setDate(shiftDay(view.first_day, days))}>›</button>
      </div></div>
      <button className="button primary report-run" disabled={!view || !!busy || empty || !view.ai_enabled} onClick={() => void analyze()}>{busy === 'ai' ? 'AI đang phân tích…' : '✦ Phân tích bằng AI'}</button>
    </section>
    {error && <div className="alert" role="alert">{error}</div>}
    {message && <div className="report-success" role="status">✓ {message}</div>}
    {view && !view.ai_enabled && <div className="alert">Backend chưa được nối với workflow báo cáo (WF11/WF12) nên chưa phân tích bằng AI được.</div>}
    {!view && busy === 'load' && <div className="panel empty">Đang tải báo cáo…</div>}

    {view && m && <div aria-busy={busy === 'load'} className={busy === 'load' ? 'report-loading' : undefined}>
      <section className="panel ai-panel">
        <div className="section-heading"><div><span className="ai-badge">AI</span><h2>Nhận xét {type === 'DAILY' ? 'ngày' : 'tuần'} {formatPeriod(view.first_day, view.last_day)}</h2></div></div>
        {view.report ? <InsightView insight={view.report.insight} status={view.report.status} busy={!!busy} onDecide={decide} />
          : <div className="empty">{empty ? 'Kỳ này không có dữ liệu cảm biến. Chọn kỳ khác hoặc bật simulator.' : 'Chưa có nhận xét cho kỳ này. Bấm “Phân tích bằng AI” để tạo.'}</div>}
      </section>

      {!empty && <>
        <section className="stats" aria-label="Chỉ số chính">{stats.map(s => { const change = compare(s.value, s.before, s.digits); return <div key={s.name}>
          <small>{s.name}</small><strong>{formatNumber(s.value, s.digits)} <em>{s.unit}</em></strong>
          <span>{change ?? 'Kỳ trước không có dữ liệu'}</span></div>; })}</section>

        <section className="panel"><div className="section-heading"><div><h2>Diễn biến {type === 'DAILY' ? 'theo giờ' : 'theo ngày'}</h2>
          <p>{formatNumber(m.telemetry_count, 0)} mẫu cảm biến · hoạt động {formatDuration(m.online_seconds)} · có người {formatDuration(m.occupied_seconds)}
            {m.data_quality === 'LIMITED' && ' · dữ liệu còn ít, kết quả chỉ để tham khảo'}</p></div></div>
          <ReportChart view={view} /></section>

        <div className="report-columns">
          <section className="panel"><h2>Thời gian bật thiết bị</h2>
            <ul className="report-bars">{Object.entries(m.device_on_seconds).map(([d, s]) => <li key={d}><span>{(DEVICE_NAMES[d] ?? d).replace(/^./, c => c.toUpperCase())}</span>
              <div><i style={{ width: `${s / longest * 100}%` }} /></div><b>{formatDuration(s)}</b></li>)}</ul></section>
          <section className="panel"><h2>Quyết định, lệnh và sự cố</h2>
            <dl className="report-facts">
              <div><dt>Quyết định tự động</dt><dd>{formatNumber(ai + rule, 0)} lượt · {formatNumber(ai, 0)} do AI, {formatNumber(rule, 0)} theo quy tắc</dd></div>
              <div><dt>Lệnh thiết bị</dt><dd>{commands ? `${m.command_counts.ACK ?? 0}/${commands} lệnh thành công` : 'Không có lệnh'}</dd></div>
              <div><dt>Điện khi phòng trống</dt><dd>{formatNumber(m.empty_kwh, 2)} kWh</dd></div>
              <div><dt>Sự cố</dt><dd>{m.incidents.length ? m.incidents.map(i => `${INCIDENT_NAMES[i.type] ?? i.type} (${i.count}${i.open ? `, ${i.open} chưa xử lý` : ''})`).join(' · ') : 'Không có sự cố'}</dd></div>
            </dl></section>
        </div>
      </>}

      <PolicyPanel view={view} busy={!!busy} onRollback={rollback} />

      <section className="panel"><h2>Báo cáo đã phân tích</h2>
        {history.length ? <ul className="report-history">{history.map(h => { const open = h.type === view.type && h.first_day === view.first_day; return <li key={h.id}>
          <button disabled={!!busy} aria-current={open || undefined} onClick={() => { setType(h.type); setDate(h.first_day); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
            <b>{h.type === 'DAILY' ? 'Ngày' : 'Tuần'} {formatPeriod(h.first_day, h.last_day)}</b><span>{h.headline}</span>
            <span className={'pill ' + (h.source === 'AI' ? 'ai' : 'muted')}>{h.source === 'AI' ? 'AI' : 'Quy tắc'}</span>
            {h.change_count > 0 ? <span className={'risk ' + STATUS_CLASS[h.status]}>{STATUS[h.status]}</span> : <span />}
          </button></li>; })}</ul> : <div className="empty">Chưa có báo cáo nào được phân tích.</div>}
      </section>
    </div>}
  </>;
}

function InsightView({ insight, status, busy, onDecide }: { insight: Insight; status: string; busy: boolean; onDecide: (s: 'APPROVED' | 'REJECTED') => void }) {
  return <>
    <div className="insight-meta">
      <span className={'pill ' + (insight.source === 'AI' ? 'ai' : 'muted')}>{insight.source === 'AI' ? `AI · ${insight.model ?? ''}` : 'Quy tắc dự phòng'}</span>
      <small>Phân tích lúc {time(insight.analyzed_at)}</small>
    </div>
    {insight.source === 'RULE' && insight.fallback_reason && <p className="note">AI chưa trả lời được lần này ({insight.fallback_reason}), nên hệ thống dùng nhận xét theo quy tắc.</p>}
    <h3 className="report-headline">{insight.headline}</h3>
    <p className="insight-summary">{insight.summary}</p>
    {insight.highlights.length > 0 && <ul className="report-highlights">{insight.highlights.map((h, i) => <li key={i} className={h.kind === 'GOOD' ? 'risk-low' : 'risk-medium'}>
      <b>{h.kind === 'GOOD' ? '✓ Tốt' : '! Cần chú ý'}</b>{h.text}</li>)}</ul>}
    {insight.recommendations.length > 0 && <><h3>Việc nên làm</h3><ol className="report-actions">{insight.recommendations.map((r, i) => <li key={i}>
      <b>{r.action}</b><p>{r.reason}</p>{r.evidence && <small>Số liệu: {r.evidence}</small>}</li>)}</ol></>}
    {insight.policy_changes.length > 0 && <div className="report-proposal">
      <div className="report-proposal-head"><h3>Đề xuất đổi ngưỡng</h3><span className={'risk ' + STATUS_CLASS[status]}>{STATUS[status]}</span></div>
      <ul>{insight.policy_changes.map(c => { const t = threshold(c.key); return <li key={c.key}><span>{t.label}</span>
        <b>{formatNumber(c.from)} → {formatNumber(c.to)} {t.unit}</b><small>{c.reason}</small></li>; })}</ul>
      {status === 'DRAFT' && <div className="report-group"><button className="button primary" disabled={busy} onClick={() => onDecide('APPROVED')}>Duyệt và áp dụng</button>
        <button className="button" disabled={busy} onClick={() => onDecide('REJECTED')}>Từ chối</button><small>Chưa có gì thay đổi cho đến khi bạn duyệt.</small></div>}
    </div>}
  </>;
}

function PolicyPanel({ view, busy, onRollback }: { view: ReportView; busy: boolean; onRollback: (v: PolicyVersion) => void }) {
  const versions = view.policy_history, active = versions.find(v => v.active);
  if (!active) return null;
  const previous = versions.find(v => v.version === active.from_version && !samePolicy(v.config, active.config));
  const origin = (v: PolicyVersion) => v.source === 'REPORT' ? 'Duyệt từ báo cáo' : v.source === 'ROLLBACK' ? `Quay lại phiên bản ${v.restored_version}` : v.version === 1 ? 'Ngưỡng ban đầu' : 'Cập nhật khác';
  return <section className="panel">
    <div className="section-heading"><div><h2>Ngưỡng đang dùng</h2><p>Phiên bản {active.version} · {origin(active)}</p></div>
      {previous && <button className="button" disabled={busy} onClick={() => onRollback(previous)}>↩ Quay lại ngưỡng trước đó</button>}</div>
    <dl className="report-thresholds">{THRESHOLDS.map(t => <div key={t.key}><dt>{t.label}</dt><dd>{formatNumber(active.config[t.key])} <small>{t.unit}</small></dd></div>)}</dl>
    {versions.length > 1 && <details className="chart-table"><summary>Lịch sử thay đổi ngưỡng</summary><div className="table-scroll"><table>
      <thead><tr><th>Phiên bản</th><th>Nguồn</th><th>Thời gian</th><th>Quạt bật/tắt</th><th>Độ ẩm</th><th>CO₂</th><th>Ánh sáng</th><th /></tr></thead>
      <tbody>{versions.map(v => <tr key={v.version}><td>{v.version}</td><td>{origin(v)}</td><td>{time(v.created_at)}</td>
        <td>{formatNumber(v.config.temperature_on)} / {formatNumber(v.config.temperature_off)}°C</td><td>{formatNumber(v.config.humidity_on)}%</td><td>{formatNumber(v.config.co2_on)} ppm</td><td>{formatNumber(v.config.light_on_below)}%</td>
        <td>{v.active ? <span className="pill">Đang dùng</span> : samePolicy(v.config, active.config) ? 'Giống hiện tại' : <button className="button" disabled={busy} onClick={() => onRollback(v)}>Dùng lại</button>}</td></tr>)}</tbody>
    </table></div></details>}
  </section>;
}

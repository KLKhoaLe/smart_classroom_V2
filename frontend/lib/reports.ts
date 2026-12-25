export type ReportType = 'DAILY' | 'WEEKLY';
export type Metrics = {
  telemetry_count: number; active_days: number; online_seconds: number; occupied_seconds: number; data_quality?: 'EMPTY' | 'LIMITED' | 'SUFFICIENT';
  avg_temperature: number | null; min_temperature: number | null; max_temperature: number | null;
  avg_humidity: number | null; max_humidity: number | null; avg_co2_ppm: number | null; max_co2_ppm: number | null;
  estimated_kwh: number; empty_kwh: number; hot_seconds: number; humid_seconds: number; stuffy_seconds: number;
  device_on_seconds: Record<string, number>; command_counts: Record<string, number>; decision_counts: Record<string, number>;
  incidents: { type: string; severity: string; count: number; open: number }[]; incident_count: number;
};
export type PolicyChange = { key: string; from: number; to: number; reason: string };
export type Insight = {
  source: 'AI' | 'RULE'; model: string | null; fallback_reason: string | null; headline: string; summary: string; analyzed_at: string;
  highlights: { kind: 'GOOD' | 'WARN'; text: string }[]; recommendations: { action: string; reason: string; evidence: string }[];
  policy_changes: PolicyChange[];
};
export type SeriesRow = { bucket: string; temperature: number | null; humidity: number | null; co2_ppm: number | null; kwh: number | null };
export type Policy = { version: number; config: Record<string, number> };
export type PolicyVersion = Policy & { active: boolean; created_at: string; source: 'REPORT' | 'ROLLBACK' | null; from_version: number | null; restored_version: number | null };
export type ReportView = {
  room: string; type: ReportType; first_day: string; last_day: string; metrics: Metrics; previous: Metrics | null; series: SeriesRow[];
  policy: Policy | null; policy_history: PolicyVersion[]; ai_enabled: boolean;
  report: { id: string; status: 'DRAFT' | 'APPROVED' | 'REJECTED'; insight: Insight } | null;
};
export type ReportListItem = { id: string; type: ReportType; status: string; first_day: string; last_day: string; headline: string; source: string; change_count: number };

export const THRESHOLDS: { key: string; label: string; unit: string }[] = [
  { key: 'temperature_on', label: 'Bật quạt khi trên', unit: '°C' },
  { key: 'temperature_off', label: 'Tắt quạt khi từ', unit: '°C trở xuống' },
  { key: 'humidity_on', label: 'Bật hút ẩm khi độ ẩm từ', unit: '%' },
  { key: 'co2_on', label: 'Bật thông gió khi CO₂ từ', unit: 'ppm' },
  { key: 'light_on_below', label: 'Bật đèn khi ánh sáng dưới', unit: '%' }
];
export const INCIDENT_NAMES: Record<string, string> = {
  SENSOR_ANOMALY: 'Cảm biến bất thường', HIGH_TEMPERATURE: 'Nhiệt độ cao', HIGH_HUMIDITY: 'Độ ẩm cao', HIGH_CO2: 'CO₂ cao', ENERGY_WASTE: 'Lãng phí điện',
  AFTER_HOURS_DOOR: 'Cửa mở ngoài giờ', DEVICE_OFFLINE: 'Thiết bị mất kết nối', COMMAND_FAILURE: 'Lỗi gửi lệnh', INVALID_PAYLOAD: 'Dữ liệu không hợp lệ', CUSTOM: 'Khác'
};
export const CHART_METRICS = [
  { key: 'temperature', label: 'Nhiệt độ', unit: '°C', digits: 1, threshold: 'temperature_on', threshold_label: 'Ngưỡng bật quạt' },
  { key: 'humidity', label: 'Độ ẩm', unit: '%', digits: 0, threshold: 'humidity_on', threshold_label: 'Ngưỡng hút ẩm' },
  { key: 'co2_ppm', label: 'CO₂', unit: 'ppm', digits: 0, threshold: 'co2_on', threshold_label: 'Ngưỡng thông gió' },
  { key: 'kwh', label: 'Điện năng', unit: 'kWh', digits: 3, threshold: null, threshold_label: '' }
] as const;

export function formatNumber(value: number | null | undefined, digits = 1): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : new Intl.NumberFormat('vi-VN', { maximumFractionDigits: digits }).format(value);
}
export function formatDay(day: string): string { const [y, m, d] = day.split('-'); return `${d}/${m}/${y}`; }
export function formatPeriod(first: string, last: string): string { return first === last ? formatDay(first) : `${formatDay(first).slice(0, 5)} – ${formatDay(last)}`; }
export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(day + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}
export function formatDuration(seconds: number): string {
  if (seconds < 60) return seconds > 0 ? 'dưới 1 phút' : '0 phút';
  const minutes = Math.round(seconds / 60), h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? `${h} giờ${m ? ` ${m} phút` : ''}` : `${m} phút`;
}
/** Difference against the previous period, or null when there is nothing meaningful to compare. */
export function compare(now: number | null, before: number | null | undefined, digits: number): string | null {
  if (now === null || before === null || before === undefined) return null;
  const diff = Number((now - before).toFixed(digits));
  return diff === 0 ? 'Bằng kỳ trước' : `${diff > 0 ? '▲ tăng' : '▼ giảm'} ${formatNumber(Math.abs(diff), digits)} so với kỳ trước`;
}
/** Every hour of the day or day of the week, with null where nothing was measured. */
export function chartSlots(view: Pick<ReportView, 'type' | 'first_day' | 'series'>, key: 'temperature' | 'humidity' | 'co2_ppm' | 'kwh') {
  const byBucket = new Map(view.series.map(r => [r.bucket, r[key]]));
  return Array.from({ length: view.type === 'DAILY' ? 24 : 7 }, (_, i) => {
    const day = view.type === 'DAILY' ? view.first_day : shiftDay(view.first_day, i), hour = view.type === 'DAILY' ? String(i).padStart(2, '0') : '00';
    return { label: view.type === 'DAILY' ? `${hour}:00` : formatDay(day).slice(0, 5), value: byBucket.get(`${day}T${hour}:00`) ?? null };
  });
}
export function samePolicy(a: Record<string, number>, b: Record<string, number>): boolean {
  return THRESHOLDS.every(t => a[t.key] === b[t.key]);
}

export async function reportRequest<T>(room: string, path = '', body?: unknown): Promise<T> {
  const response = await fetch(`/api/backend/room-reports/${encodeURIComponent(room)}${path}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, cache: 'no-store',
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error([data?.message ?? data?.error ?? `HTTP ${response.status}`].flat().join('; '));
  return data as T;
}

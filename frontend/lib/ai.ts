export type ForecastHour = {
  time: string;
  temperature: number | null;
  dew_point?: number | null;
  precipitation_probability: number | null;
  cloud_cover: number | null;
  uv_index?: number | null;
};

export type Outlook = {
  peak_temperature: number | null;
  peak_at: string | null;
  max_rain_probability: number | null;
  rain_expected_at: string | null;
  heat_risk: boolean;
  rain_risk: boolean;
  heat_threshold: number;
  rain_threshold: number;
};

export type OutdoorWeather = {
  source: string;
  scenario: string;
  label: string | null;
  observed_at: string | null;
  temperature: number | null;
  humidity: number | null;
  cloud_cover: number | null;
  precipitation: number | null;
  forecast: ForecastHour[];
  outlook: Outlook | null;
};

export type Recommendation = { command_type: string; action: string; start_in_minutes: number; reason: string };
export type Risk = { type: string; level: string; detail: string };

export type ForecastInsight = {
  source: 'AI' | 'RULE';
  model: string | null;
  summary: string;
  confidence: number | null;
  fallback_reason: string | null;
  indoor_now: number | null;
  indoor_forecast: { hour_offset: number; temperature: number | null; humidity: number | null }[];
  risks: Risk[];
  recommendations: Recommendation[];
  weather?: { scenario?: string; label?: string | null; forecast?: ForecastHour[]; outlook?: Outlook | null };
  proposal?: { desired_state: Record<string, string>; expires_at: string } | null;
  created_at: string;
};

export type ForecastResponse = {
  room: string;
  insight: ForecastInsight | null;
  weather: OutdoorWeather;
  indoor: { temperature: number; humidity: number; occupancy_count: number; observed_at: string } | null;
  scenario: string;
  forecast_enabled: boolean;
  assistant_enabled: boolean;
};

export type ChatCommand = { command_type: string; action: string; level: number | null; accepted: boolean; error?: string };
export type ChatMessage = {
  id: string;
  created_at: string;
  message: string;
  reply: string;
  intent: string;
  source: 'AI' | 'RULE';
  model: string | null;
  fallback_reason: string | null;
  commands: ChatCommand[];
};
export type ChatHistory = { room: string; assistant_enabled: boolean; manual_enabled: boolean; messages: ChatMessage[] };

export const SCENARIOS = [
  { mode: 'live', label: 'Thời tiết thật' },
  { mode: 'demo-heatwave', label: 'Nắng nóng' },
  { mode: 'demo-rain', label: 'Sắp mưa' },
  { mode: 'demo-humid', label: 'Nồm ẩm' },
  { mode: 'demo-dry', label: 'Khô mát' }
] as const;

export const DEVICE_NAMES: Record<string, string> = {
  FAN: 'quạt', LIGHT: 'đèn', VENTILATION: 'thông gió', DEHUMIDIFIER: 'máy hút ẩm'
};

export const FORECAST_ACTION_LABELS: Record<string, string> = {
  pre_cool: 'Làm mát trước đợt nóng',
  rain_guard: 'Đóng thông gió trước mưa',
  pre_dehumidify: 'Hút ẩm trước mưa'
};

export function describeCommand(c: { command_type: string; action: string; level?: number | null }): string {
  const name = DEVICE_NAMES[c.command_type] ?? c.command_type;
  const verb = c.action === 'ON' ? 'Bật' : 'Tắt';
  const level = c.action === 'ON' && c.level ? (c.command_type === 'LIGHT' ? ` ${c.level}%` : c.command_type === 'FAN' ? ` mức ${c.level}` : '') : '';
  return `${verb} ${name}${level}`;
}

export function describeStart(minutes: number): string {
  if (minutes <= 0) return 'Ngay bây giờ';
  if (minutes < 60) return `Sau ${minutes} phút`;
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return m ? `Sau ${h} giờ ${m} phút` : `Sau ${h} giờ`;
}

export async function aiRequest<T>(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const response = await fetch('/api/backend/ai/' + path, {
    method: init?.method ?? 'GET',
    headers: { 'content-type': 'application/json' },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
    signal: init?.signal
  });
  const text = await response.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non JSON */ }
  if (!response.ok) {
    const message = Array.isArray(data?.message) ? data.message.join('; ') : data?.message || data?.error || `HTTP ${response.status}`;
    throw new Error(message);
  }
  return data as T;
}

export type ChartPoint = { x: number; y: number; label: string };
export type ChartModel = {
  outdoor: ChartPoint[];
  indoor: ChartPoint[];
  markers: { x: number; label: string }[];
  yMin: number;
  yMax: number;
  xMax: number;
  threshold: number | null;
};

/** Hours from `origin` on the x axis; outdoor forecast vs AI-predicted indoor temperature. */
export function buildChart(data: ForecastResponse, now = Date.now()): ChartModel | null {
  const insight = data.insight;
  const forecast = insight?.weather?.forecast?.length ? insight.weather.forecast : data.weather.forecast;
  const origin = insight ? Date.parse(insight.created_at) : now;
  const hour = 3600000;
  const time = (iso: string) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const outdoor = (forecast ?? [])
    .filter(f => f.temperature !== null && Number.isFinite(Date.parse(f.time)))
    .map(f => ({ x: (Date.parse(f.time) - origin) / hour, y: f.temperature as number, label: `${time(f.time)} · ngoài trời ${f.temperature}°C` }))
    .filter(p => p.x >= -1 && p.x <= 6);
  const indoor: ChartPoint[] = [];
  const start = insight?.indoor_now ?? null;
  if (insight && start !== null) indoor.push({ x: 0, y: start, label: `Lúc phân tích · trong phòng ${start}°C` });
  for (const p of insight?.indoor_forecast ?? []) {
    if (p.temperature !== null) indoor.push({ x: p.hour_offset, y: p.temperature, label: `+${p.hour_offset} giờ · trong phòng (dự đoán) ${p.temperature}°C` });
  }
  if (!outdoor.length && !indoor.length) return null;
  const values = [...outdoor, ...indoor].map(p => p.y);
  const threshold = (insight?.weather?.outlook ?? data.weather.outlook)?.heat_threshold ?? null;
  if (threshold !== null) values.push(threshold);
  const yMin = Math.floor(Math.min(...values) - 1);
  const yMax = Math.ceil(Math.max(...values) + 1);
  const markers = (insight?.recommendations ?? [])
    .filter(r => r.start_in_minutes <= 360)
    .map(r => ({ x: r.start_in_minutes / 60, label: describeCommand(r) }));
  const xMax = Math.max(3, Math.ceil(Math.max(...outdoor.map(p => p.x), ...indoor.map(p => p.x), 0)));
  return { outdoor, indoor, markers, yMin, yMax, xMax: Math.min(6, xMax), threshold };
}

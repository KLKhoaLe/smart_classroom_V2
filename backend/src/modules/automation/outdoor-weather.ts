// All rooms in this installation share a site. The backend owns the provider cache
// and the demo scenario, so a demo can switch weather without restarting the service.

export const WEATHER_SCENARIOS = ['live', 'demo-dry', 'demo-humid', 'demo-heatwave', 'demo-rain'] as const;
export type WeatherScenario = typeof WEATHER_SCENARIOS[number];

export type ForecastHour = {
  time: string;
  temperature: number | null;
  dew_point: number | null;
  precipitation_probability: number | null;
  cloud_cover: number | null;
  uv_index: number | null;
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
  horizon_hours: number;
};

export type Weather = {
  source: 'open-meteo' | Exclude<WeatherScenario, 'live'> | 'unavailable';
  scenario: WeatherScenario;
  label: string | null;
  dew_point: number | null;
  observed_at: string | null;
  temperature: number | null;
  humidity: number | null;
  precipitation: number | null;
  cloud_cover: number | null;
  weather_code: number | null;
  forecast: ForecastHour[];
  outlook: Outlook | null;
};

const minute = 60_000;
const hour = 60 * minute;
const HEAT_THRESHOLD = 33;      // °C ngoài trời trong 3 giờ tới → làm mát trước
const RAIN_THRESHOLD = 70;      // % khả năng mưa trong 2 giờ tới → đóng thông gió
const FORECAST_HOURS = 7;

const SCENARIO_DATA: Record<Exclude<WeatherScenario, 'live'>, {
  label: string; temps: number[]; dew: number; rain: number[]; cloud: number[]; uv: number[]; code: number;
}> = {
  'demo-dry': { label: 'Khô ráo, mát', temps: [27, 27.5, 28, 28, 27.5, 27, 26.5], dew: 15,
    rain: [0, 0, 0, 0, 5, 5, 5], cloud: [20, 20, 25, 25, 30, 30, 30], uv: [6, 7, 7, 6, 4, 2, 1], code: 1 },
  'demo-humid': { label: 'Nồm ẩm', temps: [30, 30, 30.5, 30.5, 30, 29.5, 29], dew: 28,
    rain: [30, 40, 40, 35, 30, 30, 25], cloud: [80, 85, 85, 80, 80, 75, 75], uv: [3, 3, 3, 2, 2, 1, 0], code: 3 },
  'demo-heatwave': { label: 'Nắng nóng tăng dần', temps: [32, 34.5, 36.5, 37, 36, 34, 32], dew: 21,
    rain: [0, 0, 0, 0, 5, 10, 10], cloud: [10, 5, 5, 10, 15, 20, 25], uv: [9, 10, 11, 10, 8, 5, 2], code: 0 },
  'demo-rain': { label: 'Sắp có mưa giông', temps: [29, 28, 26.5, 26, 26, 26.5, 27], dew: 25,
    rain: [40, 85, 90, 80, 60, 40, 30], cloud: [90, 95, 100, 100, 95, 85, 80], uv: [2, 1, 0, 0, 0, 0, 0], code: 95 }
};

function empty(scenario: WeatherScenario): Weather {
  return { source: 'unavailable', scenario, label: null, dew_point: null, observed_at: null, temperature: null,
    humidity: null, precipitation: null, cloud_cover: null, weather_code: null, forecast: [], outlook: null };
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function humidityFromDew(temperature: number, dew: number): number {
  const magnus = (t: number) => Math.exp(17.62 * t / (243.12 + t));
  return Math.round(Math.min(100, 100 * magnus(dew) / magnus(temperature)));
}

export function buildOutlook(forecast: ForecastHour[], now = Date.now(), precipitation: number | null = null): Outlook {
  const within = (hours: number) => forecast.filter(h => {
    const t = Date.parse(h.time);
    return t > now - hour && t <= now + hours * hour;
  });
  let peak: ForecastHour | null = null;
  for (const h of within(3)) if (h.temperature !== null && (!peak || h.temperature > (peak.temperature ?? -Infinity))) peak = h;
  let rain: ForecastHour | null = null;
  for (const h of within(2)) {
    if (h.precipitation_probability === null) continue;
    if (!rain || h.precipitation_probability > (rain.precipitation_probability ?? -1)) rain = h;
  }
  const maxRain = rain?.precipitation_probability ?? null;
  const firstRain = within(2).find(h => (h.precipitation_probability ?? 0) >= RAIN_THRESHOLD);
  return {
    peak_temperature: peak?.temperature ?? null,
    peak_at: peak?.time ?? null,
    max_rain_probability: maxRain,
    rain_expected_at: firstRain?.time ?? null,
    heat_risk: (peak?.temperature ?? -Infinity) >= HEAT_THRESHOLD,
    rain_risk: (maxRain ?? 0) >= RAIN_THRESHOLD || (precipitation ?? 0) >= 0.2,
    heat_threshold: HEAT_THRESHOLD,
    rain_threshold: RAIN_THRESHOLD,
    horizon_hours: 3
  };
}

export class OutdoorWeather {
  private cached?: { value: Weather; retryAt: number };
  private pending?: Promise<Weather>;
  private override?: WeatherScenario;

  constructor(private readonly fetcher: typeof fetch = fetch) {}

  scenario(): WeatherScenario {
    if (this.override) return this.override;
    const env = (process.env.WEATHER_MODE || 'live') as WeatherScenario;
    return WEATHER_SCENARIOS.includes(env) ? env : 'live';
  }

  /** Switch weather at runtime (in memory; resets to WEATHER_MODE when the service restarts). */
  setScenario(mode: WeatherScenario): WeatherScenario {
    this.override = mode;
    return mode;
  }

  async read(): Promise<Weather> {
    const envMode = process.env.WEATHER_MODE || 'live';
    if (!this.override && !WEATHER_SCENARIOS.includes(envMode as WeatherScenario)) return empty('live');
    const mode = this.scenario();
    if (mode !== 'live') return this.demo(mode);
    if (this.cached && Date.now() < this.cached.retryAt) return this.cached.value;
    if (!this.pending) this.pending = this.load().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private demo(mode: Exclude<WeatherScenario, 'live'>): Weather {
    const data = SCENARIO_DATA[mode];
    const now = Date.now();
    const start = Math.floor(now / hour) * hour;
    const forecast: ForecastHour[] = data.temps.map((temperature, i) => ({
      time: new Date(start + i * hour).toISOString(), temperature, dew_point: data.dew,
      precipitation_probability: data.rain[i], cloud_cover: data.cloud[i], uv_index: data.uv[i]
    }));
    const precipitation = data.rain[0] >= 80 ? 1.2 : 0;
    return {
      source: mode, scenario: mode, label: data.label, dew_point: data.dew,
      observed_at: new Date(now).toISOString(), temperature: data.temps[0],
      humidity: humidityFromDew(data.temps[0], data.dew), precipitation,
      cloud_cover: data.cloud[0], weather_code: data.code, forecast,
      outlook: buildOutlook(forecast, now, precipitation)
    };
  }

  private async load(): Promise<Weather> {
    const latitude = Number(process.env.WEATHER_LATITUDE || 16.05);
    const longitude = Number(process.env.WEATHER_LONGITUDE || 108.20);
    let value = empty('live');
    try {
      if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
          !Number.isFinite(longitude) || Math.abs(longitude) > 180) throw new Error('Invalid coordinates');
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.search = new URLSearchParams({
        latitude: String(latitude), longitude: String(longitude),
        current: 'dew_point_2m,temperature_2m,relative_humidity_2m,precipitation,cloud_cover,weather_code',
        hourly: 'temperature_2m,dew_point_2m,precipitation_probability,cloud_cover,uv_index',
        forecast_hours: String(FORECAST_HOURS), timeformat: 'unixtime', timezone: 'auto'
      }).toString();
      const response = await this.fetcher(url, { signal: AbortSignal.timeout(2500) });
      if (!response.ok) throw new Error('Weather provider unavailable');
      const { current, hourly } = await response.json();
      const dew = current?.dew_point_2m;
      const age = Date.now() - current?.time * 1000;
      if (Number.isFinite(dew) && dew >= -80 && dew <= 60 && Number.isFinite(age) && age >= -minute && age <= 45 * minute) {
        const times: unknown[] = Array.isArray(hourly?.time) ? hourly.time : [];
        const at = (key: string, i: number) => finite(hourly?.[key]?.[i]);
        const forecast: ForecastHour[] = times
          .map((t, i) => ({ t: Number(t), i }))
          .filter(({ t }) => Number.isFinite(t))
          .slice(0, FORECAST_HOURS)
          .map(({ t, i }) => ({
            time: new Date(t * 1000).toISOString(), temperature: at('temperature_2m', i), dew_point: at('dew_point_2m', i),
            precipitation_probability: at('precipitation_probability', i), cloud_cover: at('cloud_cover', i), uv_index: at('uv_index', i)
          }));
        const precipitation = finite(current?.precipitation);
        value = {
          source: 'open-meteo', scenario: 'live', label: 'Thời tiết thực (Open-Meteo)', dew_point: dew,
          observed_at: new Date(current.time * 1000).toISOString(), temperature: finite(current?.temperature_2m),
          humidity: finite(current?.relative_humidity_2m), precipitation, cloud_cover: finite(current?.cloud_cover),
          weather_code: finite(current?.weather_code), forecast,
          outlook: forecast.length ? buildOutlook(forecast, Date.now(), precipitation) : null
        };
      }
    } catch {
      // Keep the indoor policy available when the provider is unreachable.
    }
    const retryAt = value.observed_at
      ? Math.min(Date.now() + 10 * minute, Date.parse(value.observed_at) + 45 * minute)
      : Date.now() + minute;
    this.cached = { value, retryAt };
    return value;
  }
}

/** Shared instance: the automation API and the AI API must see the same scenario. */
export const outdoorWeather = new OutdoorWeather();

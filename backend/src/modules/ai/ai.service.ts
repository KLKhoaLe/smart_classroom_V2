import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { CommandsService } from '../commands.service';
import { outdoorWeather, WEATHER_SCENARIOS, WeatherScenario } from '../automation/outdoor-weather';

const TYPES = ['FAN', 'LIGHT', 'VENTILATION', 'DEHUMIDIFIER'];
export const FORECAST_EVENT = 'AI_FORECAST_INSIGHT';
export const CHAT_EVENT = 'AI_ASSISTANT_CHAT';
export const FORECAST_PROPOSAL_SOURCE = 'WF13_AI_FORECAST';

type Recommendation = { command_type: string; action: string; start_in_minutes: number; reason: string };
type PlannedCommand = { command_type: string; action: string; level: number | null; override_minutes: number };

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function sanitizeRecommendations(input: unknown): Recommendation[] {
  if (!Array.isArray(input)) return [];
  const out: Recommendation[] = [];
  for (const r of input.slice(0, 8)) {
    if (!r || typeof r !== 'object') continue;
    const type = String((r as any).command_type || '').toUpperCase();
    const action = String((r as any).action || '').toUpperCase();
    const start = num((r as any).start_in_minutes);
    if (!TYPES.includes(type) || !['ON', 'OFF'].includes(action) || start === null) continue;
    out.push({ command_type: type, action, start_in_minutes: clamp(Math.round(start), 0, 180),
      reason: text((r as any).reason, 300) || 'Theo dự báo thời tiết.' });
  }
  return out;
}

export function sanitizeCommands(input: unknown): PlannedCommand[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: PlannedCommand[] = [];
  for (const c of input.slice(0, 4)) {
    if (!c || typeof c !== 'object') continue;
    const type = String((c as any).command_type || '').toUpperCase();
    const action = String((c as any).action || '').toUpperCase();
    if (!TYPES.includes(type) || !['ON', 'OFF'].includes(action) || seen.has(type)) continue;
    seen.add(type);
    let level: number | null = null;
    const raw = num((c as any).level);
    if (type === 'FAN') level = action === 'OFF' ? 0 : clamp(Math.round(raw ?? 2), 1, 3);
    if (type === 'LIGHT') level = action === 'OFF' ? 0 : clamp(Math.round(raw ?? 80), 10, 100);
    const minutes = num((c as any).override_minutes);
    out.push({ command_type: type, action, level, override_minutes: clamp(Math.round(minutes ?? 15), 5, 60) });
  }
  return out;
}

@Injectable()
export class AiService {
  constructor(private readonly db: DataSource, private readonly commands: CommandsService) {}

  private async roomDevice(room: string) {
    const [d] = await this.db.query(
      `SELECT d.id, d.code, d.last_seen, r.id AS room_id, r.code AS room_code, r.name AS room_name, r.timezone
       FROM devices d JOIN rooms r ON r.id=d.room_id
       WHERE (r.code=$1 OR d.code=$1) AND d.enabled ORDER BY d.code LIMIT 1`, [room]);
    if (!d) throw new NotFoundException('Không tìm thấy phòng/thiết bị đang bật: ' + room);
    return d;
  }

  // ===== Weather scenario =====
  scenario() {
    return { mode: outdoorWeather.scenario(), options: [...WEATHER_SCENARIOS] };
  }

  setScenario(mode: string) {
    if (!WEATHER_SCENARIOS.includes(mode as WeatherScenario)) throw new BadRequestException('Kịch bản không hợp lệ.');
    outdoorWeather.setScenario(mode as WeatherScenario);
    return this.scenario();
  }

  // ===== Context for n8n WF13 / WF14 =====
  async context(room: string) {
    const d = await this.roomDevice(room);
    const history = await this.db.query(
      `SELECT observed_at, temperature, humidity, co2_ppm, light_percent, occupancy_count, power_w
       FROM telemetry WHERE device_id=$1 AND observed_at > now() - interval '45 minutes'
       ORDER BY observed_at DESC, sequence DESC LIMIT 120`, [d.id]);
    const states = await this.db.query(
      `SELECT command_type, actual_state, actual_level, desired_state, desired_level, confirmed_at
       FROM device_states WHERE device_id=$1 ORDER BY command_type`, [d.id]);
    const [policy] = await this.db.query(`SELECT id, version, config FROM policies WHERE room_id=$1 AND active`, [d.room_id]);
    const overrides = await this.db.query(
      `SELECT command_type, action, level, expires_at FROM manual_overrides
       WHERE device_id=$1 AND expires_at > now() ORDER BY command_type`, [d.id]);
    // Keep the prompt small: at most ~12 evenly spaced samples.
    const step = Math.max(1, Math.ceil(history.length / 12));
    const sampled = history.filter((_: unknown, i: number) => i % step === 0).slice(0, 12);
    return {
      room: d.room_code, room_name: d.room_name, timezone: d.timezone, device_id: d.id, device_code: d.code,
      server_time: new Date().toISOString(), latest: history[0] ?? null, history: sampled,
      states, policy: policy ? { id: policy.id, version: policy.version, config: policy.config } : null,
      overrides, weather: await outdoorWeather.read()
    };
  }

  // ===== WF13: forecast insight =====
  async saveForecast(room: string, body: any) {
    const d = await this.roomDevice(room);
    const weather = await outdoorWeather.read();
    const recommendations = sanitizeRecommendations(body?.recommendations);
    const indoor = Array.isArray(body?.indoor_forecast) ? body.indoor_forecast.slice(0, 6)
      .map((p: any) => ({ hour_offset: clamp(Math.round(num(p?.hour_offset) ?? 0), 0, 6),
        temperature: num(p?.temperature), humidity: num(p?.humidity) }))
      .filter((p: any) => p.temperature !== null && p.temperature > -20 && p.temperature < 60) : [];
    const risks = Array.isArray(body?.risks) ? body.risks.slice(0, 6).map((r: any) => ({
      type: text(r?.type, 20).toUpperCase() || 'NONE', level: text(r?.level, 10).toUpperCase() || 'LOW', detail: text(r?.detail, 200)
    })) : [];
    const payload = {
      source: body?.source === 'AI' ? 'AI' : 'RULE', model: text(body?.model, 80) || null,
      summary: text(body?.summary, 1200) || 'Không có tóm tắt.', confidence: num(body?.confidence),
      fallback_reason: text(body?.fallback_reason, 120) || null, indoor_forecast: indoor, risks, recommendations,
      indoor_now: num(body?.indoor_now),
      weather: { source: weather.source, scenario: weather.scenario, label: weather.label, temperature: weather.temperature,
        forecast: weather.forecast, outlook: weather.outlook }
    };
    // Recommendations due within 30 minutes become a proposal; WF02 only applies it inside the policy's flexible zone.
    const soon = recommendations.filter(r => r.start_in_minutes <= 30);
    let proposal: any = null;
    await this.db.transaction(async q => {
      await q.query(`UPDATE control_proposals SET expires_at=now() WHERE device_id=$1 AND source=$2 AND expires_at>now()`,
        [d.id, FORECAST_PROPOSAL_SOURCE]);
      if (soon.length) {
        const desired = Object.fromEntries(soon.map(r => [r.command_type, r.action]));
        [proposal] = await q.query(
          `INSERT INTO control_proposals(id, device_id, source, desired_state, priority, reason, expires_at)
           VALUES($1,$2,$3,$4::jsonb,5,$5,now() + interval '20 minutes') RETURNING id, desired_state, expires_at`,
          [randomUUID(), d.id, FORECAST_PROPOSAL_SOURCE, JSON.stringify(desired),
            ('Dự báo AI: ' + soon.map(r => r.reason).join(' ')).slice(0, 1000)]);
      }
      await q.query(`INSERT INTO device_events(id, device_id, event_type, payload) VALUES($1,$2,$3,$4::jsonb)`,
        [randomUUID(), d.id, FORECAST_EVENT, JSON.stringify({ ...payload, proposal })]);
    });
    return this.latestForecast(room);
  }

  async latestForecast(room: string) {
    const d = await this.roomDevice(room);
    const [row] = await this.db.query(
      `SELECT payload, created_at FROM device_events WHERE device_id=$1 AND event_type=$2 ORDER BY created_at DESC LIMIT 1`,
      [d.id, FORECAST_EVENT]);
    const [latest] = await this.db.query(
      `SELECT temperature, humidity, occupancy_count, observed_at FROM telemetry WHERE device_id=$1
       ORDER BY observed_at DESC, sequence DESC LIMIT 1`, [d.id]);
    return {
      room: d.room_code, insight: row ? { ...row.payload, created_at: row.created_at } : null,
      weather: await outdoorWeather.read(), indoor: latest ?? null, scenario: outdoorWeather.scenario(),
      forecast_enabled: !!process.env.N8N_FORECAST_WEBHOOK_URL,
      assistant_enabled: !!process.env.N8N_ASSISTANT_WEBHOOK_URL
    };
  }

  private async callN8n(envName: string, body: unknown, label: string) {
    const url = process.env[envName];
    if (!url) throw new ServiceUnavailableException(`Chưa cấu hình ${envName}; ${label} chưa bật.`);
    let r: Response;
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json',
          ...(process.env.N8N_TOKEN ? { authorization: 'Bearer ' + process.env.N8N_TOKEN } : {}),
          ...(process.env.INTERNAL_WEBHOOK_TOKEN ? { 'x-smart-classroom-internal': process.env.INTERNAL_WEBHOOK_TOKEN } : {}) },
        body: JSON.stringify(body), signal: AbortSignal.timeout(45000), redirect: 'error'
      });
    } catch (e) {
      throw new ServiceUnavailableException(`Không gọi được n8n (${label}): ${(e as Error).message}`);
    }
    const raw = await r.text();
    if (!r.ok) throw new ServiceUnavailableException(`n8n (${label}) trả HTTP ${r.status}.`);
    try { const v = JSON.parse(raw); return Array.isArray(v) ? v[0] : v; } catch { return null; }
  }

  async runForecast(room: string) {
    const d = await this.roomDevice(room);
    await this.callN8n('N8N_FORECAST_WEBHOOK_URL', { room: d.room_code }, 'dự báo AI');
    return this.latestForecast(room);
  }

  // ===== WF14: natural-language assistant =====
  async chatHistory(room: string) {
    const d = await this.roomDevice(room);
    const rows = await this.db.query(
      `SELECT id, payload, created_at FROM device_events WHERE device_id=$1 AND event_type=$2 ORDER BY created_at DESC LIMIT 12`,
      [d.id, CHAT_EVENT]);
    return {
      room: d.room_code, assistant_enabled: !!process.env.N8N_ASSISTANT_WEBHOOK_URL,
      manual_enabled: !!process.env.N8N_AUTOMATION_WEBHOOK_URL,
      messages: rows.reverse().map((r: any) => ({ id: r.id, created_at: r.created_at, ...r.payload }))
    };
  }

  async chat(room: string, message: string) {
    const d = await this.roomDevice(room);
    const clean = text(message, 500);
    if (!clean) throw new BadRequestException('Tin nhắn trống.');
    const previous = (await this.chatHistory(room)).messages.slice(-4)
      .flatMap((m: any) => [{ role: 'user', content: m.message }, { role: 'assistant', content: m.reply }]);
    const plan = await this.callN8n('N8N_ASSISTANT_WEBHOOK_URL', { room: d.room_code, message: clean, history: previous }, 'trợ lý AI');
    if (!plan || typeof plan.reply !== 'string') throw new ServiceUnavailableException('n8n trả kết quả trợ lý không đúng định dạng.');
    const planned = sanitizeCommands(plan.commands);
    const results: any[] = [];
    // Each command goes through the same path as a dashboard button: backend → WF03 → queue → ACK.
    for (const c of planned) {
      try {
        await this.commands.manual({ device_id: d.id, command_type: c.command_type, action: c.action,
          override_minutes: c.override_minutes, ...(c.level !== null ? { level: c.level } : {}) } as any);
        results.push({ ...c, accepted: true });
      } catch (e) {
        results.push({ ...c, accepted: false, error: (e as Error).message });
      }
    }
    const entry = {
      message: clean, reply: text(plan.reply, 1500), intent: text(plan.intent, 30) || 'UNKNOWN',
      source: plan.source === 'AI' ? 'AI' : 'RULE', model: text(plan.model, 80) || null,
      fallback_reason: text(plan.fallback_reason, 120) || null, commands: results
    };
    const [saved] = await this.db.query(
      `INSERT INTO device_events(id, device_id, event_type, payload) VALUES($1,$2,$3,$4::jsonb) RETURNING id, created_at`,
      [randomUUID(), d.id, CHAT_EVENT, JSON.stringify(entry)]);
    return { id: saved.id, created_at: saved.created_at, ...entry };
  }
}

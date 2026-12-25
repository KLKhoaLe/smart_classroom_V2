import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { callN8n } from '../../common/n8n';

type Db = DataSource | EntityManager;
type Config = Record<string, any>;
export type PolicyChange = { key: string; from: number; to: number; reason: string };
export const REPORT_TYPES = ['DAILY', 'WEEKLY'];
export const POLICY_EVENT = 'POLICY_CHANGED';

/** Thresholds a report may propose, with hard limits and the largest move one approval can make. */
export const TUNABLE: Record<string, { min: number; max: number; step: number }> = {
  temperature_on: { min: 24, max: 34, step: 2 },
  humidity_on: { min: 55, max: 85, step: 10 },
  co2_on: { min: 800, max: 1500, step: 200 },
  light_on_below: { min: 15, max: 60, step: 15 }
};

const DEVICES = ['FAN', 'LIGHT', 'VENTILATION', 'DEHUMIDIFIER'];
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const list = (v: unknown, max: number): any[] => (Array.isArray(v) ? v.slice(0, max).filter(x => x && typeof x === 'object') : []);

export function sanitizePolicyChanges(input: unknown, config: Config): PolicyChange[] {
  const out: PolicyChange[] = [];
  for (const c of list(input, 6)) {
    const limit = TUNABLE[c.key], from = num(config?.[c.key]);
    if (!limit || from === null || typeof c.value !== 'number' || !Number.isFinite(c.value) || out.some(x => x.key === c.key)) continue;
    const stepped = clamp(c.value, from - limit.step, from + limit.step);
    const to = clamp(c.key === 'temperature_on' ? Math.round(stepped * 2) / 2 : Math.round(stepped), limit.min, limit.max);
    if (to === from) continue;
    const reason = text(c.reason, 300) || 'Theo số liệu trong kỳ.';
    out.push({ key: c.key, from, to, reason });
    // The fan's OFF threshold keeps its distance from ON, so the two never cross.
    const off = num(config.temperature_off);
    if (c.key === 'temperature_on' && off !== null) {
      out.push({ key: 'temperature_off', from: off, to: off + to - from, reason: 'Giữ nguyên khoảng cách với ngưỡng bật quạt.' });
    }
  }
  return out;
}

export function sanitizeInsight(b: any, policy: { id: string; version: number; config: Config } | null) {
  return {
    source: b?.source === 'AI' ? 'AI' : 'RULE', model: text(b?.model, 80) || null,
    fallback_reason: text(b?.fallback_reason, 120) || null,
    headline: text(b?.headline, 160) || 'Nhận xét kỳ báo cáo', summary: text(b?.summary, 1500),
    highlights: list(b?.highlights, 6).map(h => ({ kind: h.kind === 'GOOD' ? 'GOOD' : 'WARN', text: text(h.text, 300) })).filter(h => h.text),
    recommendations: list(b?.recommendations, 5).map(r => ({ action: text(r.action, 200), reason: text(r.reason, 400), evidence: text(r.evidence, 300) }))
      .filter(r => r.action),
    policy_changes: policy ? sanitizePolicyChanges(b?.policy_changes, policy.config) : [],
    base_policy_version: policy?.version ?? null
  };
}

@Injectable()
export class RoomReportService {
  constructor(private readonly db: DataSource) {}

  private async room(ref: string, q: Db = this.db, lock = false) {
    const [r] = await q.query(`SELECT id, code, name, timezone FROM rooms WHERE code=$1${lock ? ' FOR UPDATE' : ''}`, [ref]);
    if (!r) throw new NotFoundException('Không tìm thấy phòng: ' + ref);
    return r;
  }

  private async activePolicy(roomId: string, q: Db = this.db) {
    const [p] = await q.query(`SELECT id, version, config FROM policies WHERE room_id=$1 AND active`, [roomId]);
    return p ?? null;
  }

  /** `date` is any local day in the period; `previous` picks the last completed day/week (used by the schedules). */
  private async period(type: string, tz: string, date?: string, previous = false) {
    if (!REPORT_TYPES.includes(type)) throw new BadRequestException('Loại báo cáo không hợp lệ.');
    if (date !== undefined) {
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00Z') : null;
      if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new BadRequestException('Ngày không hợp lệ (YYYY-MM-DD).');
    }
    const unit = type === 'DAILY' ? 'day' : 'week', days = type === 'DAILY' ? 1 : 7;
    const [r] = await this.db.query(
      `WITH d AS (SELECT date_trunc('${unit}', COALESCE($1::date::timestamp, now() AT TIME ZONE $2)) - $3::int * interval '1 day' AS s)
       SELECT to_char(s,'YYYY-MM-DD') AS first_day, to_char(s + interval '${days - 1} days','YYYY-MM-DD') AS last_day,
              s AT TIME ZONE $2 AS period_start, (s + interval '${days} days') AT TIME ZONE $2 AS period_end,
              (s - interval '${days} days') AT TIME ZONE $2 AS previous_start FROM d`, [date ?? null, tz, previous ? days : 0]);
    return { ...r, period_start: new Date(r.period_start).toISOString(), period_end: new Date(r.period_end).toISOString(),
      previous_start: new Date(r.previous_start).toISOString() };
  }

  /**
   * Each sample counts until the next one, so energy and run time follow the real sampling interval.
   * Gaps over 330 s (longest simulator interval is 300 s) mean the device was off and count as zero.
   */
  private samples = `t AS (
    SELECT x.*, CASE WHEN gap BETWEEN 0 AND 330 THEN gap ELSE 0 END AS dt FROM (
      SELECT t.*, EXTRACT(EPOCH FROM lead(t.observed_at) OVER (PARTITION BY t.device_id ORDER BY t.observed_at, t.sequence) - t.observed_at)::float8 AS gap
      FROM telemetry t JOIN devices d ON d.id=t.device_id
      WHERE d.room_id=$1 AND t.observed_at >= $2::timestamptz AND t.observed_at < $3::timestamptz) x)`;

  private async stats(room: any, from: string, to: string, p: Config) {
    const args = [room.id, from, to];
    const [m] = await this.db.query(
      `WITH ${this.samples} SELECT count(*)::int AS telemetry_count,
         avg(temperature)::float8 AS avg_temperature, min(temperature)::float8 AS min_temperature, max(temperature)::float8 AS max_temperature,
         avg(humidity)::float8 AS avg_humidity, max(humidity)::float8 AS max_humidity,
         avg(co2_ppm)::float8 AS avg_co2_ppm, max(co2_ppm)::float8 AS max_co2_ppm,
         COALESCE(sum(power_w*dt)/3600000,0)::float8 AS estimated_kwh,
         COALESCE(sum(power_w*dt) FILTER (WHERE occupancy_count=0)/3600000,0)::float8 AS empty_kwh,
         COALESCE(sum(dt),0)::float8 AS online_seconds,
         COALESCE(sum(dt) FILTER (WHERE occupancy_count>0),0)::float8 AS occupied_seconds,
         COALESCE(sum(dt) FILTER (WHERE occupancy_count>0 AND temperature > $4::float8),0)::float8 AS hot_seconds,
         COALESCE(sum(dt) FILTER (WHERE occupancy_count>0 AND humidity >= $5::float8),0)::float8 AS humid_seconds,
         COALESCE(sum(dt) FILTER (WHERE occupancy_count>0 AND co2_ppm >= $6::float8),0)::float8 AS stuffy_seconds,
         count(DISTINCT date_trunc('day', observed_at AT TIME ZONE $7))::int AS active_days,
         ${DEVICES.map(d => `COALESCE(sum(dt) FILTER (WHERE raw_payload->'actual_state'->>'${d}'='ON'),0)::float8 AS on_${d.toLowerCase()}`).join(',\n         ')}
       FROM t`, [...args, p.temperature_on ?? 1e9, p.humidity_on ?? 1e9, p.co2_on ?? 1e9, room.timezone]);
    const inRoom = `JOIN devices d ON d.id=x.device_id WHERE d.room_id=$1`;
    const pairs = async (sql: string) => Object.fromEntries((await this.db.query(sql, args)).map((r: any) => [r.k, r.n]));
    const [commands, decisions, incidents] = await Promise.all([
      pairs(`SELECT x.status AS k, count(*)::int AS n FROM device_commands x ${inRoom} AND x.requested_at >= $2::timestamptz AND x.requested_at < $3::timestamptz GROUP BY 1`),
      pairs(`SELECT x.source AS k, count(*)::int AS n FROM automation_decisions x ${inRoom} AND x.created_at >= $2::timestamptz AND x.created_at < $3::timestamptz GROUP BY 1`),
      this.db.query(`SELECT i.type, i.severity, count(*)::int AS count, count(*) FILTER (WHERE i.status<>'RESOLVED')::int AS open
        FROM incidents i LEFT JOIN devices d ON d.id=i.device_id WHERE COALESCE(i.room_id,d.room_id)=$1
        AND i.first_seen >= $2::timestamptz AND i.first_seen < $3::timestamptz GROUP BY 1,2 ORDER BY 3 DESC, 1`, args)
    ]);
    const device_on_seconds = Object.fromEntries(DEVICES.map(d => [d, m['on_' + d.toLowerCase()]]));
    for (const d of DEVICES) delete m['on_' + d.toLowerCase()];
    return { ...m, device_on_seconds, command_counts: commands, decision_counts: decisions, incidents,
      incident_count: incidents.reduce((n: number, i: any) => n + i.count, 0) };
  }

  private async measure(room: any, type: string, period: any, policy: any) {
    const p = policy?.config ?? {};
    const unit = type === 'DAILY' ? 'hour' : 'day';
    const [metrics, previous, series] = await Promise.all([
      this.stats(room, period.period_start, period.period_end, p),
      this.stats(room, period.previous_start, period.period_start, p),
      this.db.query(`WITH ${this.samples} SELECT to_char(date_trunc('${unit}', observed_at AT TIME ZONE $4),'YYYY-MM-DD"T"HH24:00') AS bucket,
          avg(temperature)::float8 AS temperature, avg(humidity)::float8 AS humidity, avg(co2_ppm)::float8 AS co2_ppm,
          (sum(power_w*dt)/3600000)::float8 AS kwh FROM t GROUP BY 1 ORDER BY 1`,
        [room.id, period.period_start, period.period_end, room.timezone])
    ]);
    const enough = type === 'WEEKLY' ? metrics.active_days >= 4 : metrics.online_seconds >= 4 * 3600;
    const data_quality = metrics.telemetry_count === 0 ? 'EMPTY' : enough ? 'SUFFICIENT' : 'LIMITED';
    return { metrics: { ...metrics, data_quality }, previous: previous.telemetry_count ? previous : null, series };
  }

  /** Everything WF11/WF12 need to write an insight. */
  async context(ref: string, type: string, date?: string, previous = false) {
    const room = await this.room(ref);
    const period = await this.period(type, room.timezone, date, previous);
    const policy = await this.activePolicy(room.id);
    return { room: room.code, timezone: room.timezone, type, ...period, ...(await this.measure(room, type, period, policy)),
      policy, tunable: TUNABLE };
  }

  /** Numbers are always computed from telemetry; only the insight and its approval state are stored. */
  async view(ref: string, type: string, date?: string) {
    const { tunable, ...ctx } = await this.context(ref, type, date);
    const room = await this.room(ref);
    const [row] = await this.db.query(
      `SELECT id, status, metrics, created_at FROM reports WHERE room_id=$1 AND type=$2 AND period_start=$3::timestamptz AND period_end=$4::timestamptz`,
      [room.id, type, ctx.period_start, ctx.period_end]);
    const insight = row?.metrics?.insight ?? null;
    return { ...ctx, report: insight ? { id: row.id, status: row.status, insight } : null,
      ai_enabled: !!process.env[this.webhook(type)], policy_history: await this.policyHistory(room.id) };
  }

  async history(ref: string) {
    const room = await this.room(ref);
    return this.db.query(
      `SELECT id, type, status, to_char(period_start AT TIME ZONE $2,'YYYY-MM-DD') AS first_day,
              to_char((period_end AT TIME ZONE $2) - interval '1 day','YYYY-MM-DD') AS last_day,
              metrics->'insight'->>'headline' AS headline, metrics->'insight'->>'source' AS source,
              COALESCE(jsonb_array_length(metrics->'insight'->'policy_changes'),0) AS change_count
       FROM reports WHERE room_id=$1 AND metrics ? 'insight' ORDER BY period_start DESC, type LIMIT 60`, [room.id, room.timezone]);
  }

  async save(ref: string, type: string, date: string, body: any) {
    const ctx = await this.context(ref, type, date);
    const room = await this.room(ref);
    const { data_quality, ...metrics } = ctx.metrics;
    const insight = { ...sanitizeInsight(body, ctx.policy), data_quality, analyzed_at: new Date().toISOString() };
    await this.db.query(
      `INSERT INTO reports(id, room_id, type, period_start, period_end, metrics, summary, status) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,'DRAFT')
       ON CONFLICT(room_id, type, period_start, period_end) DO UPDATE SET metrics=EXCLUDED.metrics, summary=EXCLUDED.summary, status='DRAFT'`,
      [randomUUID(), room.id, type, ctx.period_start, ctx.period_end, JSON.stringify({ ...metrics, insight }), insight.summary]);
    return this.view(ref, type, date);
  }

  private webhook(type: string) { return type === 'WEEKLY' ? 'N8N_WEEKLY_REPORT_WEBHOOK_URL' : 'N8N_DAILY_REPORT_WEBHOOK_URL'; }

  /** Dashboard button "Phân tích bằng AI" → WF11 (day) or WF12 (week). */
  async run(ref: string, type: string, date?: string) {
    const ctx = await this.context(ref, type, date);
    if (ctx.metrics.data_quality === 'EMPTY') throw new BadRequestException('Kỳ này chưa có dữ liệu cảm biến để phân tích.');
    const started = Date.now();
    await callN8n(this.webhook(type), { room: ctx.room, date: ctx.first_day }, type === 'WEEKLY' ? 'báo cáo tuần WF12' : 'báo cáo ngày WF11');
    const view = await this.view(ref, type, ctx.first_day);
    // An older WF11/WF12 answers 200 without writing an insight; say so instead of showing stale text.
    if (!view.report || Date.parse(view.report.insight.analyzed_at) < started) {
      throw new ServiceUnavailableException('n8n đã chạy nhưng không lưu nhận xét. Hãy import lại WF11 và WF12 bản mới.');
    }
    return view;
  }

  // ===== Approve → new policy version; roll back → old thresholds as a new version =====
  private async policyHistory(roomId: string) {
    return this.db.query(
      `SELECT p.version, p.active, p.config, p.created_at, e.payload->>'source' AS source,
              (e.payload->>'from_version')::int AS from_version, (e.payload->>'restored_version')::int AS restored_version
       FROM policies p LEFT JOIN device_events e ON e.event_type=$2 AND e.payload->>'policy_id'=p.id::text
       WHERE p.room_id=$1 ORDER BY p.version DESC LIMIT 10`, [roomId, POLICY_EVENT]);
  }

  private async activate(q: EntityManager, roomId: string, current: any, config: Config, event: Record<string, unknown>) {
    const [{ version }] = await q.query(`SELECT max(version) + 1 AS version FROM policies WHERE room_id=$1`, [roomId]);
    const id = randomUUID();
    await q.query(`UPDATE policies SET active=false WHERE room_id=$1 AND active`, [roomId]);
    await q.query(`INSERT INTO policies(id, room_id, version, active, config) VALUES($1,$2,$3,true,$4::jsonb)`, [id, roomId, version, JSON.stringify(config)]);
    await q.query(
      `INSERT INTO device_events(id, device_id, event_type, payload) SELECT $1, d.id, $3, $4::jsonb FROM devices d WHERE d.room_id=$2 ORDER BY d.code LIMIT 1`,
      [randomUUID(), roomId, POLICY_EVENT, JSON.stringify({ policy_id: id, version, from_version: current.version, ...event })]);
  }

  async decide(ref: string, reportId: string, status: string) {
    const target = await this.db.transaction(async q => {
      const room = await this.room(ref, q, true);
      const [r] = await q.query(`SELECT id, type, status, metrics, to_char(period_start AT TIME ZONE $3,'YYYY-MM-DD') AS first_day
        FROM reports WHERE id=$1 AND room_id=$2 FOR UPDATE`, [reportId, room.id, room.timezone]);
      if (!r) throw new NotFoundException('Không tìm thấy báo cáo.');
      const changes: PolicyChange[] = r.metrics?.insight?.policy_changes ?? [];
      if (r.status !== 'DRAFT' || !changes.length) throw new ConflictException('Báo cáo này không có đề xuất ngưỡng đang chờ duyệt.');
      if (status === 'APPROVED') {
        const current = await this.activePolicy(room.id, q);
        if (!current || current.version !== r.metrics.insight.base_policy_version) {
          throw new ConflictException('Ngưỡng của phòng đã thay đổi sau khi phân tích. Hãy bấm phân tích lại rồi duyệt.');
        }
        await this.activate(q, room.id, current, { ...current.config, ...Object.fromEntries(changes.map(c => [c.key, c.to])) },
          { source: 'REPORT', report_id: r.id, changes });
      }
      await q.query(`UPDATE reports SET status=$2 WHERE id=$1`, [r.id, status]);
      return r;
    });
    return this.view(ref, target.type, target.first_day);
  }

  async rollback(ref: string, version: number) {
    await this.db.transaction(async q => {
      const room = await this.room(ref, q, true);
      const current = await this.activePolicy(room.id, q);
      const [old] = await q.query(`SELECT version, config, config = $3::jsonb AS same FROM policies WHERE room_id=$1 AND version=$2`,
        [room.id, version, JSON.stringify(current?.config ?? {})]);
      if (!current || !old) throw new NotFoundException('Không tìm thấy phiên bản ngưỡng này.');
      if (old.same) throw new ConflictException('Phòng đang dùng đúng các ngưỡng này rồi.');
      await this.activate(q, room.id, current, old.config, { source: 'ROLLBACK', restored_version: old.version });
    });
    const room = await this.room(ref);
    return { policy: await this.activePolicy(room.id), policy_history: await this.policyHistory(room.id) };
  }
}

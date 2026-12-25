// Room reports: period maths, WF11/WF12 insight, approve → new thresholds, roll back.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { InitialSchema1792200000000 } = require('../dist/database/migrations/1792200000000-InitialSchema');
const { IncidentsReportsV11792500000000 } = require('../dist/database/migrations/1792500000000-IncidentsReportsV1');
const { seed } = require('../dist/database/seed');
const { RoomReportService, sanitizePolicyChanges } = require('../dist/modules/reports/room-report.service');

const device = '20000000-0000-4000-8000-000000000001';
// Same result shape as TypeORM: raw UPDATE/DELETE returns [rows, count].
function wrap(pg) { return { query: async (sql, args) => { if (args === undefined) return (await pg.exec(sql)).at(-1)?.rows || []; const r = await pg.query(sql, args); return /^\s*(UPDATE|DELETE)\b/i.test(sql) ? [r.rows, r.affectedRows ?? 0] : r.rows; }, transaction: fn => pg.transaction(tx => fn(wrap(tx))) }; }
async function setup() {
  const pg = new PGlite(), db = wrap(pg);
  await new InitialSchema1792200000000().up(db); await new IncidentsReportsV11792500000000().up(db); await seed(db);
  let sequence = 0;
  const run = randomUUID();
  const sample = (at, v = {}) => { const { on = {}, ...rest } = v;
    const r = { temperature: 27, humidity: 60, occupancy: 10, co2: 800, power: 360, ...rest };
    return db.query(`INSERT INTO telemetry(id,event_id,run_id,device_id,sequence,observed_at,temperature,humidity,light_percent,occupancy_count,co2_ppm,power_w,door_open,simulated,raw_payload)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,50,$9,$10,$11,false,true,$12::jsonb)`, [randomUUID(), randomUUID(), run, device, ++sequence, at,
      r.temperature, r.humidity, r.occupancy, r.co2, r.power, JSON.stringify({ actual_state: on })]); };
  return { pg, db, sample, reports: new RoomReportService(db) };
}
const wf = name => require('../../n8n-workflows/' + name);
function runCode(workflow, name, $json, outputs = {}, env = {}, all = []) {
  const node = workflow.nodes.find(n => n.name === name);
  const $ = key => ({ first: () => ({ json: outputs[key] }), item: { json: outputs[key] } });
  const $input = { first: () => ({ json: $json }), all: () => all.map(json => ({ json })) };
  return new Function('$json', '$', '$input', '$env', node.parameters.jsCode)($json, $, $input, env);
}
const env = { GROQ_API_KEY: 'k', INTERNAL_WEBHOOK_TOKEN: 't' };
const insight = (extra = {}) => ({ source: 'AI', model: 'm', headline: 'Phòng hơi nóng', summary: 'Tóm tắt.', highlights: [{ kind: 'WARN', text: 'Nóng' }],
  recommendations: [{ action: 'Bật quạt sớm', reason: 'r', evidence: 'e' }], policy_changes: [{ key: 'temperature_on', value: 29, reason: 'Làm mát sớm' }], ...extra });

test('daily numbers use the local day, the real sampling interval and skip offline gaps', async () => {
  const s = await setup();
  try {
    // Vietnam day 2026-12-24 is 2026-12-23T17:00Z .. 2026-12-24T17:00Z.
    await s.sample('2026-12-23T16:59:50Z', { temperature: 99 - 60 });
    for (let i = 0; i <= 6; i++) await s.sample(new Date(Date.parse('2026-12-24T01:00:00Z') + i * 10000).toISOString(), { on: { FAN: 'ON' }, temperature: 31 });
    await s.sample('2026-12-24T10:00:00Z', { occupancy: 0, power: 720 });
    await s.sample('2026-12-24T10:00:10Z', { occupancy: 0 });
    const v = await s.reports.view('A101', 'DAILY', '2026-12-24');
    assert.equal(v.period_start, '2026-12-23T17:00:00.000Z');
    assert.equal(v.metrics.telemetry_count, 9);
    assert.equal(v.metrics.online_seconds, 70, '6 × 10 s + 10 s; the nine hour gap does not count');
    assert.ok(Math.abs(v.metrics.estimated_kwh - (360 * 60 + 720 * 10) / 3.6e6) < 1e-9);
    assert.ok(Math.abs(v.metrics.empty_kwh - 720 * 10 / 3.6e6) < 1e-9);
    assert.equal(v.metrics.device_on_seconds.FAN, 60);
    assert.equal(v.metrics.hot_seconds, 60);
    assert.deepEqual(v.series.map(x => x.bucket), ['2026-12-24T08:00', '2026-12-24T17:00']);
    assert.equal(v.previous.telemetry_count, 1);
    assert.equal(v.report, null);
    const week = await s.reports.view('A101', 'WEEKLY', '2026-12-24');
    assert.deepEqual([week.first_day, week.last_day, week.metrics.telemetry_count], ['2026-12-21', '2026-12-27', 10]);
    assert.equal(week.metrics.data_quality, 'LIMITED');
    await assert.rejects(() => s.reports.view('A101', 'DAILY', '2026-02-31'), /Ngày không hợp lệ/);
    // Schedules ask for the completed period, not the day that has just begun.
    const local = d => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });
    assert.equal((await s.reports.context('A101', 'DAILY', undefined, true)).first_day, local(Date.now() - 86400000));
  } finally { await s.pg.close(); }
});

test('policy proposals are bounded and keep the fan thresholds apart', () => {
  const config = { temperature_on: 30, temperature_off: 28, humidity_on: 75, co2_on: 1200, light_on_below: 30, command_ttl_seconds: 60 };
  assert.deepEqual(sanitizePolicyChanges([{ key: 'temperature_on', value: 10, reason: 'x' }], config).map(c => [c.key, c.from, c.to]),
    [['temperature_on', 30, 28], ['temperature_off', 28, 26]]);
  assert.deepEqual(sanitizePolicyChanges([{ key: 'co2_on', value: 5000 }, { key: 'co2_on', value: 900 }, { key: 'command_ttl_seconds', value: 5 },
    { key: 'humidity_on', value: 75 }, { key: 'light_on_below', value: '40' }], config).map(c => [c.key, c.to]), [['co2_on', 1400]]);
});

test('approve activates new thresholds once; rollback restores the old ones as a new version', async () => {
  const s = await setup();
  try {
    await s.sample('2026-12-24T01:00:00Z'); await s.sample('2026-12-24T01:00:10Z');
    const saved = await s.reports.save('A101', 'DAILY', '2026-12-24', insight());
    assert.equal(saved.report.status, 'DRAFT');
    assert.equal(saved.policy.version, 1, 'saving an insight never changes the policy');
    const approved = await s.reports.decide('A101', saved.report.id, 'APPROVED');
    assert.deepEqual([approved.report.status, approved.policy.version, approved.policy.config.temperature_on, approved.policy.config.temperature_off, approved.policy.config.co2_on],
      ['APPROVED', 2, 29, 27, 1200]);
    assert.equal(approved.policy_history[0].source, 'REPORT');
    await assert.rejects(() => s.reports.decide('A101', saved.report.id, 'APPROVED'), /đang chờ duyệt/);

    const back = await s.reports.rollback('A101', 1);
    assert.deepEqual([back.policy.version, back.policy.config.temperature_on, back.policy.config.temperature_off], [3, 30, 28]);
    assert.deepEqual([back.policy_history[0].source, back.policy_history[0].restored_version, back.policy_history[0].from_version], ['ROLLBACK', 1, 2]);
    await assert.rejects(() => s.reports.rollback('A101', 1), /đúng các ngưỡng này/);
    await assert.rejects(() => s.reports.rollback('A101', 99), /Không tìm thấy/);
    assert.equal((await s.db.query('SELECT count(*)::int n FROM policies WHERE active', []))[0].n, 1);

    // A proposal computed from thresholds that are no longer active must not be applied.
    const stale = await s.reports.save('A101', 'DAILY', '2026-12-24', insight());
    await s.reports.rollback('A101', 2);
    await assert.rejects(() => s.reports.decide('A101', stale.report.id, 'APPROVED'), /đã thay đổi sau khi phân tích/);
    assert.equal((await s.reports.decide('A101', stale.report.id, 'REJECTED')).policy.config.temperature_on, 29);
    assert.equal((await s.reports.history('A101')).length, 1);
  } finally { await s.pg.close(); }
});

test('WF11/WF12: schedule picks the finished period, AI output is validated, fallback stays usable', async () => {
  const s = await setup();
  try {
    for (let i = 0; i < 5; i++) await s.sample(new Date(Date.parse('2026-12-24T01:00:00Z') + i * 10000).toISOString(), { temperature: 32, co2: 1300 });
    for (const [file, type] of [['11_DAILY_REPORT.json', 'DAILY'], ['12_WEEKLY_AI_OPTIMIZATION.json', 'WEEKLY']]) {
      const w = wf(file);
      const scheduled = runCode(w, 'Configuration', { timestamp: 'x' }, {}, env)[0].json;
      assert.equal(scheduled.previous, true);
      assert.throws(() => runCode(w, 'Configuration', { headers: {}, body: {} }, {}, env), /UNAUTHORIZED/);
      const config = runCode(w, 'Configuration', { headers: { 'x-smart-classroom-internal': 't' }, body: { room: 'A101', date: '2026-12-24' } }, {}, env)[0].json;
      assert.ok(!JSON.stringify(config).includes('"k"'), 'the Groq key is not stored in execution data');
      assert.deepEqual(runCode(w, 'One Item per Room', null, { Configuration: config }, {}, [{ code: 'A101' }, { code: 'B2' }]).map(i => i.json.room), ['A101']);
      const ctx = JSON.parse(JSON.stringify(await s.reports.context('A101', type, '2026-12-24')));
      const built = runCode(w, 'Build Report Request', { statusCode: 200, body: ctx }, { Configuration: config }).json;
      assert.equal(built.use_ai, true);
      // Groq strict mode requires every object to be closed and every property required.
      (function closed(x) { if (x.type === 'object') { assert.equal(x.additionalProperties, false); assert.deepEqual(x.required, Object.keys(x.properties)); Object.values(x.properties).forEach(closed); } if (x.items) closed(x.items); })(built.ai_request.response_format.json_schema.schema);
      const answer = content => ({ statusCode: 200, body: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] } });
      const { source, model, ...ai } = insight();
      const good = runCode(w, 'Validate AI or Fallback', answer(ai), { 'Build Report Request': built }).json;
      assert.deepEqual([good.insight.source, good.insight.type, good.insight.date], ['AI', type, ctx.first_day]);
      const bad = runCode(w, 'Validate AI or Fallback', answer({ ...ai, summary: '' }), { 'Build Report Request': built }).json.insight;
      assert.deepEqual([bad.source, bad.fallback_reason], ['RULE', 'AI_SUMMARY_INVALID']);
      const saved = await s.reports.save('A101', type, ctx.first_day, bad);
      assert.deepEqual(saved.report.insight.policy_changes.map(c => [c.key, c.to]), [['temperature_on', 29], ['temperature_off', 27], ['co2_on', 1100]]);
      const blank = runCode(w, 'Build Report Request', { statusCode: 200, body: JSON.parse(JSON.stringify(await s.reports.context('A101', type, '2026-10-01'))) }, { Configuration: config }).json;
      assert.deepEqual([blank.use_ai, blank.fallback_reason, blank.rule.policy_changes.length], [false, 'NO_DATA', 0]);
    }
  } finally { await s.pg.close(); }
});

test('run: calls n8n and refuses to present an old result as new', async () => {
  const s = await setup();
  let save = false; const calls = [];
  const server = http.createServer((q, a) => { let d = ''; q.on('data', c => d += c); q.on('end', async () => { calls.push(JSON.parse(d));
    if (save) await s.reports.save('A101', 'DAILY', '2026-12-24', insight()); a.end('{}'); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  process.env.N8N_DAILY_REPORT_WEBHOOK_URL = `http://127.0.0.1:${server.address().port}/`;
  try {
    await assert.rejects(() => s.reports.run('A101', 'DAILY', '2026-12-24'), /chưa có dữ liệu/);
    await s.sample('2026-12-24T01:00:00Z');
    await assert.rejects(() => s.reports.run('A101', 'DAILY', '2026-12-24'), /import lại WF11/);
    save = true;
    assert.equal((await s.reports.run('A101', 'DAILY', '2026-12-24')).report.insight.source, 'AI');
    assert.deepEqual(calls.at(-1), { room: 'A101', date: '2026-12-24' });
  } finally { delete process.env.N8N_DAILY_REPORT_WEBHOOK_URL; server.close(); await s.pg.close(); }
});

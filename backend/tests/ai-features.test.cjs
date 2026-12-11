// AI features: forecast-aware WF02 rules, WF13 forecast advisor, WF14 assistant, /api/ai endpoints.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { InitialSchema1792200000000 } = require('../dist/database/migrations/1792200000000-InitialSchema');
const { ActuatorLevels1792700000000 } = require('../dist/database/migrations/1792700000000-ActuatorLevels');
const { AutomationRunsV31792398000000 } = require('../dist/database/migrations/1792398000000-AutomationRunsV3');
const { seed } = require('../dist/database/seed');
const { DeviceService } = require('../dist/modules/device.service');
const { TelemetryService } = require('../dist/modules/telemetry.service');
const { CommandsService } = require('../dist/modules/commands.service');
const { AiService, sanitizeCommands } = require('../dist/modules/ai/ai.service');
const { OutdoorWeather, outdoorWeather } = require('../dist/modules/automation/outdoor-weather');

const device = '20000000-0000-4000-8000-000000000001';
function wrap(pg) { return { query: async (sql, args) => { if (args === undefined) return (await pg.exec(sql)).at(-1)?.rows || []; const r = await pg.query(sql, args); return /^\s*(UPDATE|DELETE)\b/i.test(sql) ? [r.rows, r.affectedRows ?? 0] : r.rows; }, transaction: fn => pg.transaction(tx => fn(wrap(tx))) }; }
async function setup() {
  const pg = new PGlite(), db = wrap(pg);
  await new InitialSchema1792200000000().up(db); await new ActuatorLevels1792700000000().up(db);
  await new AutomationRunsV31792398000000().up(db); await seed(db);
  const devices = new DeviceService(db), telemetry = new TelemetryService(db, devices), commands = new CommandsService(db, devices);
  return { pg, db, devices, telemetry, commands, ai: new AiService(db, commands) };
}
const wf = name => require('../../n8n-workflows/' + name);
function runCode(workflow, name, $json, outputs = {}, extra = {}) {
  const node = workflow.nodes.find(n => n.name === name);
  const $ = key => ({ first: () => ({ json: outputs[key] }) });
  const $input = { first: () => ({ json: extra.input }) };
  const out = new Function('$json', '$', '$input', '$env', node.parameters.jsCode)($json, $, $input, extra.env || {});
  return Array.isArray(out) ? out[0].json : out.json;
}

test('weather scenarios switch at runtime and expose heat/rain outlook', async () => {
  const w = new OutdoorWeather(async () => { throw Error('offline'); });
  w.setScenario('demo-heatwave');
  const heat = await w.read();
  assert.equal(heat.source, 'demo-heatwave');
  assert.equal(heat.forecast.length, 7);
  assert.equal(heat.outlook.heat_risk, true);
  assert.ok(heat.outlook.peak_temperature >= 36);
  w.setScenario('demo-rain');
  const rain = await w.read();
  assert.equal(rain.outlook.rain_risk, true);
  assert.equal(rain.outlook.heat_risk, false);
  w.setScenario('demo-dry');
  const dry = await w.read();
  assert.equal(dry.dew_point, 15);
  assert.equal(dry.outlook.rain_risk || dry.outlook.heat_risk, false);
  w.setScenario('live');
  assert.equal((await w.read()).source, 'unavailable');
});

test('WF02 forecast rules: pre-cool before heat, close ventilation and dehumidify before rain', async () => {
  const s = await setup();
  try {
    const workflow = wf('02_AI_DECISION_ENGINE_V3.json');
    const policy = await s.devices.policy('A101');
    const states = await s.db.query('SELECT * FROM device_states WHERE device_id=$1', [device]);
    const config = { max_age_seconds: 120, max_observation_gap_seconds: 20, co2_critical_ppm: 2000, humidity_critical_percent: 90, ai_enabled: false };
    const weather = new OutdoorWeather();
    async function decide(reading, scenario) {
      const run = randomUUID();
      for (let i = 0; i < 3; i++) {
        await s.telemetry.create({ device_id: device, event_id: randomUUID(), run_id: run, sequence: i,
          observed_at: new Date(Date.now() - (2 - i) * 10000).toISOString(), light_percent: 50, occupancy_count: 4,
          power_w: 400, door_open: false, ...reading });
      }
      const rows = (await s.telemetry.list(device)).filter(r => r.run_id === run);
      weather.setScenario(scenario);
      const env = body => ({ statusCode: 200, body });
      const ctx = runCode(workflow, 'Build Decision Context', null, {
        'Validate Decision Input': { input: { device_id: device, telemetry_id: rows[0].id, event_id: rows[0].event_id }, config, room: 'A101' },
        'Get Dashboard Context': env({ devices: [{ id: device, code: 'ESP32_A101', room_code: 'A101', states }], decisions: [] }),
        'Get Active Proposals': env([]), 'Get Active Policy': env(policy), 'Get Recent Telemetry': env(rows),
        'Get Outdoor Weather': env(await weather.read())
      });
      return runCode(workflow, 'Finalize Decision', runCode(workflow, 'AI Gate and Cache', ctx)).decision_payload;
    }
    // 29 °C is inside the flexible fan band (28..30): without a forecast the rule holds OFF.
    const warm = { temperature: 29, humidity: 60, co2_ppm: 800 };
    const calm = await decide(warm, 'demo-dry');
    assert.equal(calm.actions.FAN, 'OFF');
    const hot = await decide(warm, 'demo-heatwave');
    assert.equal(hot.actions.FAN, 'ON');
    assert.ok(hot.evidence.weather.forecast_actions.includes('pre_cool'));
    assert.ok(hot.evidence.actuator_levels.FAN >= 2);
    assert.match(hot.reason, /làm mát trước/);

    // Flexible ventilation/dehumidifier band: rain forecast closes ventilation and starts drying.
    const muggy = { temperature: 28.5, humidity: 72, co2_ppm: 1100 };
    assert.deepEqual((await decide(muggy, 'demo-dry')).evidence.allowed_actions.VENTILATION, ['ON', 'OFF']);
    const rainy = await decide(muggy, 'demo-rain');
    assert.deepEqual(rainy.evidence.allowed_actions.VENTILATION, ['OFF']);
    assert.equal(rainy.actions.DEHUMIDIFIER, 'ON');
    assert.ok(rainy.evidence.weather.forecast_actions.includes('rain_guard'));

    // Humid room: dry air outside → ventilate; rain coming → dehumidify instead.
    const humid = { temperature: 29, humidity: 80, co2_ppm: 720 };
    assert.equal((await decide(humid, 'demo-dry')).evidence.weather.strategy, 'ventilate');
    const wet = await decide(humid, 'demo-rain');
    assert.equal(wet.evidence.weather.strategy, 'dehumidify');
    assert.equal(wet.actions.VENTILATION, 'OFF');

    // Air quality still wins over the rain guard.
    assert.equal((await decide({ temperature: 28.5, humidity: 72, co2_ppm: 1300 }, 'demo-rain')).actions.VENTILATION, 'ON');
  } finally { await s.pg.close(); }
});

test('WF13 forecast: rule baseline, AI validation and fallback', () => {
  const workflow = wf('13_AI_WEATHER_FORECAST.json');
  const config = { ai_enabled: true, ai_model: 'm', groq_api_key: 'k' };
  const hour = 3600000, start = Math.floor(Date.now() / hour) * hour;
  const forecast = [32, 34.5, 36.5, 37, 36, 34, 32].map((t, i) => ({ time: new Date(start + i * hour).toISOString(), temperature: t, precipitation_probability: 0 }));
  const context = { statusCode: 200, body: { timezone: 'Asia/Ho_Chi_Minh', latest: { temperature: 29, humidity: 60, occupancy_count: 10 },
    history: [], states: [], policy: { config: { temperature_on: 30, humidity_on: 75 } },
    weather: { source: 'demo-heatwave', temperature: 32, forecast, outlook: { heat_risk: true, rain_risk: false, peak_temperature: 37, peak_at: forecast[3].time } } } };
  const built = runCode(workflow, 'Build Forecast Context', context, { Configuration: { room: 'A101', config } });
  assert.equal(built.use_ai, true);
  assert.equal(built.rule.risks[0].type, 'HEAT');
  assert.equal(built.rule.recommendations[0].command_type, 'FAN');
  assert.equal(built.rule.indoor_forecast.length, 3);
  assert.ok(built.rule.indoor_forecast[2].temperature > 29);
  const ok = { statusCode: 200, body: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
    summary: 'Nóng dần', confidence: 0.8, indoor_forecast: [{ hour_offset: 1, temperature: 30.5, humidity: 60 }],
    risks: [{ type: 'HEAT', level: 'HIGH', detail: 'x' }], recommendations: [{ command_type: 'FAN', action: 'ON', start_in_minutes: 10, reason: 'r' }] }) } }] } };
  assert.equal(runCode(workflow, 'Validate AI or Fallback', ok, { 'Build Forecast Context': built }).insight.source, 'AI');
  const bad = runCode(workflow, 'Validate AI or Fallback', { statusCode: 429, body: {} }, { 'Build Forecast Context': built });
  assert.equal(bad.insight.source, 'RULE');
  assert.equal(bad.insight.fallback_reason, 'AI_HTTP_429');
});

test('WF14 assistant: Vietnamese fallback parser and AI validation', () => {
  const workflow = wf('14_AI_ROOM_ASSISTANT.json');
  const context = { statusCode: 200, body: { latest: { temperature: 29, humidity: 70, co2_ppm: 800, light_percent: 40, occupancy_count: 4 }, states: [], weather: {} } };
  const plan = message => runCode(workflow, 'Build Assistant Request', context,
    { Configuration: { room: 'A101', message, history: [], config: { ai_enabled: false } } });
  assert.deepEqual(plan('Bật quạt mức 3 và tắt đèn').rule.commands.map(c => [c.command_type, c.action, c.level]),
    [['FAN', 'ON', 3], ['LIGHT', 'OFF', 0]]);
  assert.equal(plan('bật tất cả thiết bị').rule.commands.length, 4);
  assert.ok(plan('bật tất cả thiết bị').rule.commands.every(c => c.action === 'ON'));
  assert.equal(plan('Phòng ngột ngạt quá').rule.intent, 'SCENE');
  assert.deepEqual(plan('Nhiệt độ bao nhiêu?').rule.commands, []);
  const base = plan('nóng quá');
  const reply = c => ({ statusCode: 200, body: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(c) } }] } });
  assert.equal(runCode(workflow, 'Validate AI or Fallback', reply({ reply: 'Ok', intent: 'CONTROL', commands: [{ command_type: 'FAN', action: 'ON', level: 3, override_minutes: 15 }] }),
    { 'Build Assistant Request': base }).source, 'AI');
  const invalid = runCode(workflow, 'Validate AI or Fallback', reply({ reply: 'x', intent: 'CONTROL', commands: [{ command_type: 'DOOR', action: 'ON', level: 0, override_minutes: 5 }] }),
    { 'Build Assistant Request': base });
  assert.equal(invalid.source, 'RULE');
  assert.equal(invalid.fallback_reason, 'AI_COMMANDS_INVALID');
});

test('sanitizeCommands clamps levels and drops unknown devices', () => {
  assert.deepEqual(sanitizeCommands([{ command_type: 'FAN', action: 'ON', level: 9 }, { command_type: 'DOOR', action: 'ON' },
    { command_type: 'LIGHT', action: 'OFF', level: 50 }, { command_type: 'VENTILATION', action: 'ON', level: 7, override_minutes: 999 }]), [
    { command_type: 'FAN', action: 'ON', level: 3, override_minutes: 15 },
    { command_type: 'LIGHT', action: 'OFF', level: 0, override_minutes: 15 },
    { command_type: 'VENTILATION', action: 'ON', level: null, override_minutes: 60 }]);
});

test('AiService: forecast insight → proposal; assistant plan → WF03 manual requests → chat log', async () => {
  const s = await setup();
  const received = [];
  const server = http.createServer((req, res) => {
    let data = ''; req.on('data', c => data += c); req.on('end', () => {
      const body = JSON.parse(data || '{}'); received.push({ url: req.url, body });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/assistant') return res.end(JSON.stringify({ reply: 'Đã bật quạt mức 3 và tắt đèn.', intent: 'CONTROL', source: 'AI', model: 'm',
        commands: [{ command_type: 'FAN', action: 'ON', level: 3, override_minutes: 10 }, { command_type: 'LIGHT', action: 'OFF', level: 0, override_minutes: 10 }] }));
      res.end('{}');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const saved = { a: process.env.N8N_ASSISTANT_WEBHOOK_URL, m: process.env.N8N_AUTOMATION_WEBHOOK_URL };
  process.env.N8N_ASSISTANT_WEBHOOK_URL = base + '/assistant';
  process.env.N8N_AUTOMATION_WEBHOOK_URL = base + '/wf03';
  try {
    outdoorWeather.setScenario('demo-heatwave');
    const ctx = await s.ai.context('A101');
    assert.equal(ctx.device_id, device);
    assert.equal(ctx.weather.outlook.heat_risk, true);

    const insight = { source: 'AI', model: 'm', summary: 'Nắng nóng lúc 14:00', confidence: 0.8, indoor_now: 29,
      indoor_forecast: [{ hour_offset: 1, temperature: 30.2, humidity: 60 }], risks: [{ type: 'HEAT', level: 'HIGH', detail: 'x' }],
      recommendations: [{ command_type: 'FAN', action: 'ON', start_in_minutes: 10, reason: 'Làm mát trước' },
        { command_type: 'VENTILATION', action: 'OFF', start_in_minutes: 90, reason: 'Sau' }, { command_type: 'DOOR', action: 'ON', start_in_minutes: 0, reason: 'x' }] };
    const latest = await s.ai.saveForecast('A101', insight);
    assert.equal(latest.insight.source, 'AI');
    assert.equal(latest.insight.recommendations.length, 2);
    assert.equal(latest.insight.weather.scenario, 'demo-heatwave');
    let proposals = await s.devices.listProposals(device);
    assert.equal(proposals.length, 1);
    assert.deepEqual(proposals[0].desired_state, { FAN: 'ON' });
    await s.ai.saveForecast('A101', { ...insight, recommendations: [] });
    proposals = await s.devices.listProposals(device);
    assert.equal(proposals.length, 0, 'new insight expires the previous forecast proposal');

    const chat = await s.ai.chat('A101', 'Nóng quá, bật quạt mạnh và tắt đèn');
    assert.equal(chat.source, 'AI');
    assert.deepEqual(chat.commands.map(c => [c.command_type, c.action, c.level, c.accepted]), [['FAN', 'ON', 3, true], ['LIGHT', 'OFF', 0, true]]);
    const wf03 = received.filter(r => r.url === '/wf03').map(r => r.body);
    assert.deepEqual(wf03.map(b => [b.command_type, b.action, b.level, b.source, b.override_minutes]),
      [['FAN', 'ON', 3, 'MANUAL', 10], ['LIGHT', 'OFF', 0, 'MANUAL', 10]]);
    const history = await s.ai.chatHistory('A101');
    assert.equal(history.messages.length, 1);
    assert.equal(history.messages[0].reply, 'Đã bật quạt mức 3 và tắt đèn.');
    await s.ai.chat('A101', 'còn bây giờ?');
    assert.equal(received.filter(r => r.url === '/assistant').at(-1).body.history.length, 2, 'previous turn is sent as context');
  } finally {
    outdoorWeather.setScenario('live');
    for (const [k, v] of [['N8N_ASSISTANT_WEBHOOK_URL', saved.a], ['N8N_AUTOMATION_WEBHOOK_URL', saved.m]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    server.close(); await s.pg.close();
  }
});

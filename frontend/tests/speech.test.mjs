import test from 'node:test';
import assert from 'node:assert/strict';
import { listen, speechErrorMessage } from '../lib/speech.ts';

const result = (...parts) => ({ results: parts.map(transcript => [{ transcript }]) });
function session(options) {
  const r = { start() {}, stop() {}, abort() {} }, texts = [], ends = [];
  const s = listen(r, { onText: t => texts.push(t), onDone: (...a) => ends.push(a) }, options);
  return { r, s, texts, ends };
}
const wait = ms => new Promise(done => setTimeout(done, ms));

test('words appear while speaking and the text is delivered once at the end', () => {
  const { r, texts, ends } = session();
  r.onresult(result('bật')); r.onresult(result('bật quạt')); r.onresult(result('bật quạt', ' mức 3'));
  const end = r.onend; end(); end();
  assert.deepEqual(texts, ['bật', 'bật quạt', 'bật quạt mức 3']);
  assert.deepEqual(ends, [['bật quạt mức 3', null]]);
});
test('stop keeps partial words even when the browser never ends the session', async () => {
  const { r, s, ends } = session({ stopMs: 5 });
  r.onresult(result('tắt đèn')); s.stop(); await wait(30);
  assert.deepEqual(ends, [['tắt đèn', null]]);
});
test('a browser that returns nothing reports an error instead of staying silent', async () => {
  const { r, ends } = session({ silentMs: 5 });
  await wait(30); assert.deepEqual(ends, []); // still waiting for microphone permission
  r.onaudiostart(); await wait(30);
  assert.deepEqual(ends, [['', 'no-result']]);
  assert.match(speechErrorMessage('no-result', true), /Brave.*Chrome/);
});
test('an error keeps the partial text but does not mark it ready to send', () => {
  const { r, ends } = session();
  r.onresult(result('tắt')); r.onerror({ error: 'network' });
  assert.deepEqual(ends, [['tắt', 'network']]);
});

'use client';

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { aiRequest, describeCommand, type ChatHistory, type ChatMessage } from '../lib/ai';

const SUGGESTIONS = ['Nóng quá', 'Bật quạt mức 3 và tắt đèn', 'Phòng ngột ngạt quá', 'Chuẩn bị thuyết trình', 'Phòng đang bao nhiêu độ?', 'Tắt tất cả thiết bị'];

type Recognition = { lang: string; interimResults: boolean; maxAlternatives: number; start(): void; stop(): void;
  onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null };

function getRecognition(): Recognition | null {
  if (typeof window === 'undefined') return null;
  const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!Ctor) return null;
  const r: Recognition = new Ctor();
  r.lang = 'vi-VN'; r.interimResults = true; r.maxAlternatives = 1;
  return r;
}

function speak(text: string) {
  try {
    if (typeof window === 'undefined' || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'vi-VN';
    const voice = window.speechSynthesis.getVoices().find(v => v.lang?.toLowerCase().startsWith('vi'));
    if (voice) u.voice = voice;
    window.speechSynthesis.speak(u);
  } catch { /* speech is optional */ }
}

export default function AiAssistant({ room, onCommandSent }: { room: string; onCommandSent?: () => void }) {
  const [history, setHistory] = useState<ChatHistory | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(true);
  const recognition = useRef<Recognition | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try { setHistory(await aiRequest<ChatHistory>('assistant/' + encodeURIComponent(room))); }
    catch (e) { setError((e as Error).message); }
  }, [room]);

  useEffect(() => { void load(); setVoiceSupported(getRecognition() !== null); }, [load]);
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' }); }, [history, pending]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || pending) return;
    setPending(message); setInput(''); setError('');
    try {
      const reply = await aiRequest<ChatMessage>('assistant/' + encodeURIComponent(room), { method: 'POST', body: { message } });
      setHistory(h => h ? { ...h, messages: [...h.messages, reply].slice(-12) } : h);
      if (speakReplies) speak(reply.reply);
      if (reply.commands.some(c => c.accepted)) onCommandSent?.();
    } catch (e) {
      setError((e as Error).message);
      setInput(message);
    } finally { setPending(null); }
  }

  function onSubmit(e: FormEvent) { e.preventDefault(); void send(input); }

  function toggleVoice() {
    if (listening) { recognition.current?.stop(); return; }
    const r = getRecognition();
    if (!r) return;
    recognition.current = r;
    let finalText = '';
    r.onresult = (e: any) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) finalText += t; else interim += t;
      }
      setInput((finalText + interim).trim());
    };
    r.onerror = (e: any) => setError(e?.error === 'not-allowed' ? 'Trình duyệt chưa cho phép dùng micro.' : 'Không nhận được giọng nói: ' + (e?.error ?? 'lỗi'));
    r.onend = () => { setListening(false); if (finalText.trim()) void send(finalText); };
    setListening(true); setError('');
    r.start();
  }

  const enabled = history?.assistant_enabled !== false;

  return <section className="panel ai-panel assistant">
    <div className="section-heading">
      <div>
        <span className="ai-badge">AI</span>
        <h2>Trợ lý điều khiển bằng lời nói</h2>
        <p>Nói hoặc gõ yêu cầu tự nhiên. AI hiểu ý, trả lời và gửi lệnh qua WF03 như nút bấm tay.</p>
      </div>
      <label className="speak-toggle"><input type="checkbox" checked={speakReplies} onChange={e => setSpeakReplies(e.target.checked)} /> Đọc câu trả lời</label>
    </div>
    {history && !history.assistant_enabled && <div className="alert">Backend chưa cấu hình N8N_ASSISTANT_WEBHOOK_URL (WF14).</div>}
    {history && history.assistant_enabled && !history.manual_enabled && <div className="alert">Chưa cấu hình N8N_AUTOMATION_WEBHOOK_URL (WF03): trợ lý trả lời được nhưng chưa gửi lệnh.</div>}

    <div className="chat-log" ref={logRef} aria-live="polite">
      {!history?.messages.length && !pending && <div className="empty">Thử: “Phòng nóng quá, bật quạt mạnh lên”.</div>}
      {history?.messages.map(m => <div key={m.id} className="turn">
        <div className="bubble user">{m.message}</div>
        <div className="bubble bot">
          <p>{m.reply}</p>
          {m.commands.length > 0 && <div className="cmd-row">{m.commands.map((c, i) =>
            <span key={i} className={'cmd ' + (c.accepted ? 'ok' : 'fail')} title={c.error}>{c.accepted ? '✓' : '✗'} {describeCommand(c)}</span>)}</div>}
          <small>{m.source === 'AI' ? `AI · ${m.model ?? ''}` : `Quy tắc dự phòng${m.fallback_reason ? ' (' + m.fallback_reason + ')' : ''}`} · {new Date(m.created_at).toLocaleTimeString('vi-VN')}</small>
        </div>
      </div>)}
      {pending && <div className="turn"><div className="bubble user">{pending}</div><div className="bubble bot typing">AI đang suy nghĩ…</div></div>}
    </div>

    <div className="suggestions">{SUGGESTIONS.map(s => <button key={s} className="chip" disabled={!!pending || !enabled} onClick={() => void send(s)}>{s}</button>)}</div>
    {error && <div className="alert" role="status">{error}</div>}
    <form className="chat-input" onSubmit={onSubmit}>
      {voiceSupported && <button type="button" className={'mic' + (listening ? ' on' : '')} onClick={toggleVoice} disabled={!!pending || !enabled}
        aria-label={listening ? 'Dừng ghi âm' : 'Nói bằng giọng'} title="Nói tiếng Việt (Chrome/Edge)">{listening ? '■' : '🎤'}</button>}
      <input value={input} onChange={e => setInput(e.target.value)} maxLength={500} disabled={!!pending || !enabled}
        placeholder={listening ? 'Đang nghe…' : 'Ví dụ: bật đèn 60% và mở thông gió'} aria-label="Yêu cầu cho trợ lý" />
      <button className="button primary" type="submit" disabled={!!pending || !input.trim() || !enabled}>Gửi</button>
    </form>
  </section>;
}

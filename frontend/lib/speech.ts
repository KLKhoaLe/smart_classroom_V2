export type Recognition = { lang: string; interimResults: boolean; maxAlternatives: number; start(): void; stop(): void; abort(): void;
  onaudiostart: (() => void) | null; onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null };

type Handlers = {
  /** Called on every partial result, so words appear while the user is speaking. */
  onText(text: string): void;
  /** Called exactly once. `error` is null when the text is ready to send. */
  onDone(text: string, error: string | null): void;
};

export function speechErrorMessage(code: string, brave = false): string {
  switch (code) {
    case 'not-allowed': return 'Trình duyệt chưa cho phép dùng micro. Bấm biểu tượng cạnh thanh địa chỉ để cấp quyền.';
    case 'audio-capture': return 'Không tìm thấy micro. Kiểm tra micro đã cắm và được chọn trong Windows.';
    case 'network':
    case 'service-not-allowed':
    case 'no-result': return brave
      ? 'Brave không hỗ trợ dịch vụ nhận giọng nói. Hãy mở trang này bằng Chrome hoặc Edge để nói, hoặc gõ yêu cầu.'
      : 'Chưa nhận được chữ nào. Kiểm tra micro và mạng, hoặc mở trang bằng Chrome/Edge.';
    case 'no-speech': return 'Không nghe thấy tiếng nói. Hãy bấm micro và nói lại.';
    default: return 'Không nhận được giọng nói: ' + code;
  }
}

/** Runs one listening session. Some browsers never fire result/end events, so both waits have a limit. */
export function listen(r: Recognition, h: Handlers, { permissionMs = 25000, silentMs = 10000, stopMs = 1500 } = {}): { stop(): void } {
  let text = '', done = false, stopTimer: ReturnType<typeof setTimeout> | undefined;
  const finish = (error: string | null) => {
    if (done) return;
    done = true;
    clearTimeout(silentTimer); clearTimeout(stopTimer);
    r.onaudiostart = r.onresult = r.onerror = r.onend = null;
    try { r.abort(); } catch { /* already stopped */ }
    h.onDone(text, error);
  };
  // The first wait is longer because the user may still be answering the microphone prompt.
  let silentTimer = setTimeout(() => finish('no-result'), permissionMs);
  r.onaudiostart = () => { clearTimeout(silentTimer); silentTimer = setTimeout(() => finish('no-result'), silentMs); };
  r.onresult = e => {
    clearTimeout(silentTimer);
    text = Array.from(e.results as ArrayLike<any>, x => x[0].transcript).join('').trim();
    h.onText(text);
  };
  r.onerror = e => finish(e?.error ?? 'unknown');
  r.onend = () => finish(text ? null : 'no-result');
  try { r.start(); } catch { finish('no-result'); }
  return {
    stop() {
      if (done || stopTimer) return;
      stopTimer = setTimeout(() => finish(text ? null : 'no-result'), stopMs);
      try { r.stop(); } catch { finish(text ? null : 'no-result'); }
    }
  };
}

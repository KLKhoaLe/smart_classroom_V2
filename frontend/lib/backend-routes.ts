export function isAllowedBackendDelete(path: readonly string[]): boolean {
  return path.length === 3 && path[0] === 'overrides' && /^[A-Za-z0-9_-]{1,100}$/.test(path[1])
    && ['FAN', 'LIGHT', 'VENTILATION', 'DEHUMIDIFIER'].includes(path[2]);
}

const getPaths = new Set(['dashboard', 'rooms', 'devices', 'commands', 'telemetry', 'incidents', 'notifications', 'health']);

const ROOM = /^[A-Za-z0-9_-]{1,100}$/;

/** AI endpoints the browser may use. /ai/context and POST /ai/forecast/:room stay n8n-only. */
export function isAllowedAiRoute(method: string, path: readonly string[]): boolean {
  if (path[0] !== 'ai') return false;
  const route = path.slice(1);
  if (route.length === 2 && route[0] === 'weather' && route[1] === 'scenario') return method === 'GET' || method === 'POST';
  if (route.length === 2 && route[0] === 'forecast' && ROOM.test(route[1])) return method === 'GET';
  if (route.length === 3 && route[0] === 'forecast' && ROOM.test(route[1]) && route[2] === 'run') return method === 'POST';
  if (route.length === 2 && route[0] === 'assistant' && ROOM.test(route[1])) return method === 'GET' || method === 'POST';
  return false;
}

/** AI calls wait for n8n + Groq, so the proxy gives them more time. */
export function isSlowAiRoute(path: readonly string[]): boolean {
  return (path[0] === 'room-reports' && path[2] === 'run') || path[0] === 'ai' && (path[1] === 'assistant' || (path[1] === 'forecast' && path[3] === 'run'));
}

/** Reports page. The n8n-only paths (context, POST insight) stay private. */
export function isAllowedReportRoute(method: string, path: readonly string[]): boolean {
  if (path[0] !== 'room-reports' || !ROOM.test(path[1] ?? '')) return false;
  if (method === 'GET') return path.length === 2 || (path.length === 3 && path[2] === 'history');
  return method === 'POST' && path.length === 3 && ['run', 'decision', 'rollback'].includes(path[2]);
}

export function isAllowedBackendGet(path: readonly string[]): boolean {
  if (path[0] === 'ai') return isAllowedAiRoute('GET', path);
  if (path[0] === 'room-reports') return isAllowedReportRoute('GET', path);
  if (path.length === 1) return getPaths.has(path[0]);
  if (path[0] === 'incidents' && path.length === 2 && /^[0-9a-f-]{36}$/i.test(path[1])) return true;
  // Chỉ mở API đọc override đã có; không mở toàn bộ nhóm automation.
  return path.length === 3 && path[0] === 'automation' && path[1] === 'overrides'
    && /^[A-Za-z0-9_-]{1,100}$/.test(path[2]);
}

export function isAllowedBackendMutation(method: string, path: readonly string[]): boolean {
  if(method==='DELETE') return isAllowedBackendDelete(path);
  if(path[0]==='ai') return isAllowedAiRoute(method, path);
  if(path[0]==='room-reports') return isAllowedReportRoute(method, path);
  const route=path.join('/');
  if(method==='POST' && ['commands/manual','incidents'].includes(route)) return true;
  if(method==='PATCH' && /^incidents\/[0-9a-f-]{36}$/i.test(route)) return true;
  if(method==='PATCH' && /^notifications\/[0-9a-f-]{36}\/read$/i.test(route)) return true;
  return false;
}

/** Blocks cross-site writes. Compares with Host because behind a proxy (Caddy) req.nextUrl.origin is the internal address. */
export function isSameOrigin(origin: string | null, host: string | null): boolean {
  if (!origin || !host) return false;
  try { return new URL(origin).host === host.toLowerCase(); } catch { return false; }
}

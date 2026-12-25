import { ServiceUnavailableException } from '@nestjs/common';

/** Calls an n8n production webhook and returns its JSON (first item when n8n answers with a list). */
export async function callN8n(envName: string, body: unknown, label: string) {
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

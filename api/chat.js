// Vercel serverless function: a thin, stateless proxy to the OpenAI Responses API.
// * The API key lives only in the server environment (OPENAI_API_KEY); the browser never sees it.
// * Tools are executed in the browser against the live SQLite data, so the server never needs the data.
// * Model is configurable (OPENAI_MODEL, comma-separated preference list) with automatic fallback
//   when a model is unavailable to the key.
export const config = { maxDuration: 60 };

const DEFAULT_MODELS = ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'];
const MAX_BODY_CHARS = 400_000;
const hits = new Map(); // best-effort per-IP rate limit (per warm instance)

function rateLimited(ip) {
  const now = Date.now(), windowMs = 60_000, limit = 40;
  const arr = (hits.get(ip) || []).filter(t => now - t < windowMs);
  arr.push(now); hits.set(ip, arr);
  return arr.length > limit;
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    return res.status(200).json({ ok: true, configured: Boolean(process.env.OPENAI_API_KEY), models: modelList() });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const key = process.env.OPENAI_API_KEY;
  if (!key) return res.status(500).json({ error: 'OPENAI_API_KEY is not configured on the server.' });

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (rateLimited(ip)) return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'Invalid JSON' }); } }
  if (!body || JSON.stringify(body).length > MAX_BODY_CHARS) return res.status(413).json({ error: 'Request too large' });
  const { instructions, input, previous_response_id, tools, model: preferred } = body;
  if (!Array.isArray(input) || !input.length) return res.status(400).json({ error: 'input must be a non-empty array' });

  const models = [...new Set([preferred, ...modelList()].filter(Boolean))].filter(m => modelList().includes(m));
  let lastErr = null;
  for (const model of models) {
    const payload = { model, instructions, input, tools, tool_choice: 'auto', parallel_tool_calls: true, store: true };
    if (previous_response_id) payload.previous_response_id = previous_response_id;
    if (process.env.OPENAI_REASONING_EFFORT) payload.reasoning = { effort: process.env.OPENAI_REASONING_EFFORT };
    try {
      const r = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok) return res.status(200).json({ ...data, _model: model });
      const code = data?.error?.code || '';
      const msg = data?.error?.message || `HTTP ${r.status}`;
      lastErr = { status: r.status, error: msg, code, model };
      // Try the next model only if this one is unavailable to the key.
      if (r.status === 404 || code === 'model_not_found' || /model/i.test(code) || (r.status === 403 && /model/i.test(msg))) continue;
      return res.status(r.status).json(lastErr);
    } catch (e) {
      lastErr = { status: 502, error: `Upstream error: ${e.message}`, model };
    }
  }
  return res.status(lastErr?.status || 502).json(lastErr || { error: 'No model available' });
}

function modelList() {
  const env = (process.env.OPENAI_MODEL || '').split(',').map(s => s.trim()).filter(Boolean);
  return [...new Set([...env, ...DEFAULT_MODELS])];
}

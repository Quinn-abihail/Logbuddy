// Vercel serverless function: POST /api/generate
import { handle } from '../lib/ai.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body || '{}'); } catch { body = null; }
  }
  const out = await handle(body, process.env, req.headers);
  res.status(out.status).json(out.body);
}

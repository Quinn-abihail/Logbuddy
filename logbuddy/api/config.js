// Vercel serverless function: GET /api/config — tells the app whether accounts are switched on.
import { publicConfig } from '../lib/auth.js';

export default function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  res.status(200).json(publicConfig(process.env));
}

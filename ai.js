// Shared AI logic for LogBuddy. Runs on the server only — the API key never reaches the browser.
import { verifyUser } from './auth.js';

// Supports Anthropic (default) or any OpenAI-compatible API (OpenAI, Groq, OpenRouter, Gemini's OpenAI endpoint).

const SYSTEM = `You write entries for a Nigerian university student's SIWES (Students Industrial Work Experience Scheme) industrial training logbook.

Strict rules:
- Stay faithful to the student's note. Never add activities, tools, software, people, results or outcomes the student did not mention. You may only expand, clarify and polish what they gave.
- Write in the first person, past tense, in professional but plain language suitable for an industrial training logbook.
- Keep it realistic for an entry-level trainee. Typical tasks (verifying images and audio for quality and accuracy, writing and testing scripts, documenting results, reporting to a supervisor) may be described ONLY if the student mentioned them.
- If the note is very short, expand it modestly. Do not pad with filler, generic statements about "the importance of teamwork", or invented detail.
- Vary sentence openings and wording so entries on different days do not read the same.
- Use British/Nigerian English spelling (e.g. "organised", "analysed").
- Respond with JSON only, no markdown fences, no commentary.`;

const TONES = {
  formal: 'Make the wording more formal and polished.',
  simpler: 'Use simpler, plainer words and shorter sentences, still professional.',
  shorter: 'Make it shorter: about 70 to 90 words for the activities.',
  longer: 'Make it a little longer: about 130 to 150 words for the activities, by explaining the mentioned tasks more fully, never by adding new tasks.'
};

function clip(s, n) {
  return String(s || '').trim().slice(0, n);
}

function noteBlock(b) {
  const a = b.answers || {};
  return [
    `Date: ${clip(b.dateLabel, 60)}`,
    `Student's note: ${clip(b.note, 2000)}`,
    a.tools ? `Tools or software used: ${clip(a.tools, 500)}` : 'Tools or software used: (not stated — do not name any specific tools)',
    a.problem ? `Problem faced and how it was solved: ${clip(a.problem, 800)}` : 'Problem faced: (not stated — do not mention any problem)',
    a.learned ? `What was learned: ${clip(a.learned, 800)}` : 'What was learned: (not stated — infer only directly from the tasks above)'
  ].join('\n');
}

function avoidBlock(b) {
  const list = (Array.isArray(b.avoid) ? b.avoid : []).slice(0, 6).map((s) => `- ${clip(s, 200)}`);
  return list.length ? `\nRecent entries began like this. Do not reuse these openings or phrasings:\n${list.join('\n')}` : '';
}

function buildPrompt(b) {
  if (b.action === 'daily') {
    return `${noteBlock(b)}
${avoidBlock(b)}
${b.tone && TONES[b.tone] ? '\nStyle: ' + TONES[b.tone] : ''}

Write the logbook entry for this day.
Return JSON exactly in this shape:
{"activities": "<description of the day's activities, about 80 to 150 words (nearer 80 if the note is short)>", "skills": "<one short sentence listing the skills and knowledge gained>"}`;
  }
  if (b.action === 'rewrite') {
    return `${noteBlock(b)}

Current entry:
Activities: ${clip(b.current?.activities, 3000)}
Skills and knowledge gained: ${clip(b.current?.skills, 600)}

Rewrite this entry. ${TONES[b.tone] || 'Improve the wording.'} Keep every fact faithful to the student's note above and add nothing new.
Return JSON exactly in this shape:
{"activities": "...", "skills": "..."}`;
  }
  if (b.action === 'weekly') {
    const entries = (Array.isArray(b.entries) ? b.entries : []).slice(0, 7)
      .map((e) => `${clip(e.dateLabel, 60)}: ${clip(e.activities, 1500)} (Skills: ${clip(e.skills, 400)})`)
      .join('\n\n');
    return `These are the saved daily logbook entries for Week ${clip(b.week, 5)}:

${entries}

Write a weekly summary paragraph of about 100 to 170 words in the first person, past tense, summarising the main activities and what was learned this week. Use only what appears in the entries above.
Return JSON exactly in this shape:
{"summary": "..."}`;
  }
  return null;
}

async function callAnthropic(prompt, env) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.AI_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: env.AI_MODEL || 'claude-haiku-5-5',
      max_tokens: 900,
      system: SYSTEM,
      messages: [{ role: 'user', content: prompt }]
    })
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data?.error?.message || 'AI request failed'), { upstream: r.status });
  return (data.content || []).map((c) => c.text || '').join('');
}

async function callOpenAICompatible(prompt, env) {
  const base = (env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  // Gemini models "think" before answering and that thinking counts toward max_tokens,
  // so keep thinking low and leave plenty of room for the actual entry.
  const gemini = base.includes('generativelanguage.googleapis.com');
  const r = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.AI_API_KEY}` },
    body: JSON.stringify({
      model: env.AI_MODEL || (gemini ? 'gemini-3.8-flash' : 'gpt-4o-mini'),
      max_tokens: gemini ? 4096 : 900,
      ...(gemini ? { reasoning_effort: 'low' } : {}),
      temperature: 0.7,
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: prompt }
      ]
    })
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data?.error?.message || 'AI request failed'), { upstream: r.status });
  return data.choices?.[0]?.message?.content || '';
}

function parseJSON(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('The AI reply was not in the expected format.');
  return JSON.parse(text.slice(start, end + 1));
}

function friendly(err) {
  const s = err.upstream;
  if (s === 401 || s === 403) return 'The AI key on the server is missing or invalid. Check the AI_API_KEY setting.';
  if (s === 429) return 'The AI service is busy or your usage limit was reached. Wait a minute and try again.';
  if (s >= 500) return 'The AI service is having trouble right now. Please try again shortly.';
  return 'Could not generate the entry. Please try again.';
}

// Returns { status, body }
export async function handle(body, env, headers = {}) {
  if (!env.AI_API_KEY) return { status: 500, body: { error: 'The server has no AI_API_KEY set. See README for setup.' } };
  if (env.REQUIRE_LOGIN === 'true') {
    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return { status: 500, body: { error: 'REQUIRE_LOGIN is on but Supabase is not set up on the server.' } };
    const user = await verifyUser(env, headers.authorization);
    if (!user) return { status: 401, body: { error: 'Please log in (on the Profile page) to use AI writing.' } };
  }
  if (env.APP_PASSCODE && headers['x-app-passcode'] !== env.APP_PASSCODE) {
    return { status: 401, body: { error: 'Wrong or missing app passcode. Enter it on the Profile page.' } };
  }
  if (!body || typeof body !== 'object') return { status: 400, body: { error: 'Bad request.' } };
  if (body.action !== 'weekly' && !clip(body.note, 2000)) return { status: 400, body: { error: 'Please type a note first.' } };
  const prompt = buildPrompt(body);
  if (!prompt) return { status: 400, body: { error: 'Unknown action.' } };

  try {
    const provider = (env.AI_PROVIDER || 'anthropic').toLowerCase();
    const text = provider === 'anthropic' ? await callAnthropic(prompt, env) : await callOpenAICompatible(prompt, env);
    const out = parseJSON(text);
    if (body.action === 'weekly') {
      if (!out.summary) throw new Error('empty');
      return { status: 200, body: { summary: String(out.summary).trim() } };
    }
    if (!out.activities) throw new Error('empty');
    return { status: 200, body: { activities: String(out.activities).trim(), skills: String(out.skills || '').trim() } };
  } catch (err) {
    console.error('[LogBuddy AI]', err.upstream || '', err.message);
    return { status: 502, body: { error: friendly(err) } };
  }
}

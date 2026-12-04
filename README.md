# LogBuddy — SIWES Logbook Helper

Turn short daily notes ("picture verification, audio verification, wrote scripts, tested scripts") into formal SIWES logbook entries, weekly summaries and printable exports. LogBuddy is an installable Progressive Web App (PWA), so it can go on your phone's home screen and work offline. Only the AI writing needs internet.

## What's inside

```
logbuddy/
├── public/               ← the app (works offline)
│   ├── index.html
│   ├── app.js            ← all app logic, data saved in the browser (localStorage)
│   ├── styles.css        ← purple & gold, mobile-first, plus print/PDF styles
│   ├── manifest.webmanifest
│   ├── sw.js             ← service worker (offline caching)
│   └── icons/
├── api/generate.js       ← Vercel serverless function (POST /api/generate)
├── api/config.js         ← tells the app whether accounts are switched on
├── lib/auth.js           ← login check for the AI endpoint
├── supabase.sql          ← one-time database setup for accounts
├── lib/ai.js             ← AI prompts and API calls (server-side only)
├── server.js             ← zero-dependency Node server (local use, Render, Railway…)
├── .env.example          ← the settings you need
├── vercel.json
└── package.json
```

There's nothing to `npm install`: the project has no dependencies.

## Settings (environment variables)

| Variable | Required | What it does |
|---|---|---|
| `AI_API_KEY` | Yes | Your AI provider's API key. It stays on the server and never reaches the browser. |
| `AI_PROVIDER` | No | `anthropic` (default) or `openai` for any OpenAI-compatible API. |
| `AI_MODEL` | No | Model name. Defaults: `claude-haiku-5-5` (Anthropic) or `gpt-4o-mini` (OpenAI). |
| `AI_BASE_URL` | No | Only for `openai` mode, e.g. `https://api.groq.com/openai/v1`, `https://openrouter.ai/api/v1`, or `https://generativelanguage.googleapis.com/v1beta/openai` (Google Gemini). |
| `APP_PASSCODE` | Optional | Stops strangers who find your URL from spending your AI credit. Enter the same passcode on the app's Profile page. |
| `SUPABASE_URL` | For accounts | Your Supabase Project URL. |
| `SUPABASE_ANON_KEY` | For accounts | Your Supabase **anon** or **publishable** key. Never use the `service_role` or secret key. |
| `REQUIRE_LOGIN` | Recommended with accounts | Set to `true` so only logged-in users can use AI writing. This is a simpler alternative to `APP_PASSCODE`. |

## Getting a free AI key (Google Gemini)

If you don't have an AI key, Google's Gemini API has a free tier and needs no card.

1. Go to https://aistudio.google.com and sign in with a Google account.
2. Click **Get API key → Create API key** and copy it.
3. Use these settings (in `.env` or Vercel's Environment Variables):

```
AI_PROVIDER=openai
AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
AI_API_KEY=<the key you copied>
AI_MODEL=gemini-3.8-flash
```

Model names change often. If you get an error about the model, copy a current **Flash** model name from AI Studio into `AI_MODEL`. The free tier has daily limits, which is plenty for one student but may run short if many people share your link. Google may also use free-tier requests to improve its products.

## Run it on your computer

1. Install Node.js 18 or newer from nodejs.org.
2. In the `logbuddy` folder, copy `.env.example` to `.env` and put your key in `AI_API_KEY`.
3. Run `node server.js`.
4. Open http://localhost:3000.

## Deploy to Vercel (free, recommended)

1. Create a free account at github.com and upload this folder as a new repository. On the repository page, choose **Add file → Upload files** and drag in everything inside `logbuddy/`, including `api`, `lib` and `public`.
2. Create a free account at vercel.com and sign in with GitHub.
3. Click **Add New → Project**, pick your repository, and click **Import**. Leave Framework Preset as **Other**.
4. Open **Environment Variables** and add `AI_API_KEY`, plus `APP_PASSCODE` and any other settings you want.
5. Click **Deploy**. After about a minute you'll get a link like `https://logbuddy-yourname.vercel.app`.
6. Open the link on your phone in Chrome and tap **Install app**, or use the browser menu and choose **Add to Home screen**. On iPhone, open it in Safari, tap Share, then **Add to Home Screen**.

If you change environment variables later, go to **Deployments** in Vercel, open the latest one, and click **Redeploy** so the change takes effect.

## Turn on accounts (sign up, log in, sync across phones)

Accounts are optional. Without them, the app works as before and saves everything on the phone. With them, each student gets a free account, and their logbook syncs to the cloud. The app still works offline and syncs when the phone reconnects.

1. Create a free account at supabase.com and click **New project**. Pick a region close to Nigeria (for example Europe West or South Africa). Then wait about a minute.
2. Go to **SQL Editor → New query**, paste everything from `supabase.sql`, and click **Run**. This creates the `logbooks` table and locks it so each user can only see their own logbook.
3. Go to **Authentication → URL Configuration**. Set **Site URL** to your app's link, such as `https://logbuddy-yourname.vercel.app`, and add the same link under **Redirect URLs**. Email confirmation and password-reset links come back here.
4. Go to **Project Settings → API** (or **API Keys**) and copy the **Project URL** and the **anon / publishable** key.
5. In Vercel, add these as Environment Variables: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `REQUIRE_LOGIN=true`. Then **Redeploy**.
6. Open the app. The Profile page now shows **Create account** and **Log in**, and a 👤 button appears at the top.

How sign-up works:
- Supabase emails a confirmation link by default. Students should open it on the same phone. To skip that step while testing, turn off **Confirm email** under **Authentication → Sign In / Providers → Email**.
- Supabase's built-in email sender only sends a few emails per hour. Before many students use the app, add your own email service under **Authentication → Emails → SMTP Settings** (Resend and Brevo have free tiers).
- Free Supabase projects pause after about a week with no activity. Open the Supabase dashboard to wake one up.

How syncing behaves:
- Every change saves on the phone first, then syncs a few seconds later. You can also tap **Sync now** on Profile.
- When the same day is edited on two phones, the most recently saved version wins. Deletions sync too.
- When a student logs in on a phone that already has entries, the app asks whether to add them to the account or remove them. Entries from a different account are never mixed in.
- **Log out** lets the student keep the logbook on the phone or remove it (useful on a shared phone). **Delete my cloud copy** removes the logbook from the cloud.

## Deploy to Render instead (any Node host works)

1. Push the folder to GitHub as above.
2. On render.com, create a **New → Web Service** from your repository.
3. Set Build Command to blank (or `echo none`) and Start Command to `node server.js`.
4. Add the environment variables, then deploy.

## Using LogBuddy

1. **Profile first.** Enter your details and your training start date so the weeks line up. Training weeks run Monday to Friday by default; switch to Monday to Saturday on Profile if you need it.
2. **Week numbering.** If your official logbook counts this week as a later week (for example, you're starting from Week 2), set "I am currently in Week…" on the Progress page.
3. **Backfill.** On Progress, tap any red (missing) day to write a note for it.
4. **Write.** Type or dictate a note (🎤 uses your browser's speech recognition and works best in Chrome), answer the optional questions, and tap **Write my entry**.
5. **Review.** Edit the entry by hand or use More formal, Simpler, Shorter, Longer or Regenerate, then save. **Always check that the entry matches what you actually did**, since your supervisor signs off on it.
6. **No internet?** Tap **Save note for later**. The day shows as gold ("note only") until you generate it from the Logbook.
7. **Weekly summary.** On the Logbook tab, each week with saved entries has a **Generate weekly summary** button. The Supervisor's comment is left blank for your supervisor.
8. **Export.** Use the PDF button for any day, week or the whole logbook, and choose **Save as PDF** in the print dialog. Use **Copy text** when you want to transcribe into the official logbook.
9. **Back up.** Your data lives only in your browser on that device. On Profile, use **Download backup** regularly, and **Restore from backup** on a new phone.

## How the AI is kept honest

The server prompt (`lib/ai.js`) tells the model to:

- stay faithful to your note and never add tasks, tools or results you didn't mention
- write in the first person and past tense, in professional logbook language, at 80–150 words
- expand very short notes modestly instead of padding them
- vary its wording; the app sends the openings of your recent entries so the model avoids repeating them

Unanswered follow-up questions are passed as "not stated, do not mention" so the model can't invent a problem or a tool.

## Notes and limits

- Accounts use email and password. Deleting a whole account (not just its logbook) is done by the app owner in Supabase under **Authentication → Users**.
- The Backup button on Profile still works with or without an account.
- The PDF uses the browser's print-to-PDF, so it works offline and needs no extra libraries.
- After you update the app files, bump `CACHE` in `public/sw.js` (for example from `logbuddy-v3` to `logbuddy-v4`) so installed copies pick up the change.

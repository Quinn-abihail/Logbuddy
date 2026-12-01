// Account helpers (Supabase). The URL and anon/publishable key are safe to send to the browser:
// Row Level Security in supabase.sql makes sure each user can only read and write their own logbook.

const trim = (u) => String(u || '').replace(/\/$/, '');

export function publicConfig(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return { accounts: false, requireLogin: false };
  return {
    accounts: true,
    supabaseUrl: trim(env.SUPABASE_URL),
    supabaseKey: env.SUPABASE_ANON_KEY,
    requireLogin: env.REQUIRE_LOGIN === 'true'
  };
}

// Returns the Supabase user for a "Bearer <token>" header, or null.
export async function verifyUser(env, authHeader) {
  if (!authHeader || !/^Bearer\s+\S+/i.test(authHeader) || !env.SUPABASE_URL) return null;
  try {
    const r = await fetch(`${trim(env.SUPABASE_URL)}/auth/v1/user`, {
      headers: { apikey: env.SUPABASE_ANON_KEY, authorization: authHeader }
    });
    if (!r.ok) return null;
    const u = await r.json();
    return u && u.id ? u : null;
  } catch {
    return null;
  }
}

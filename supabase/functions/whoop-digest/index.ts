// supabase/functions/whoop-digest/index.ts
//
// Emails the owner one short line per new day of Whoop sleep and recovery.
// Called once a day by pg_cron (migration 007). Reads only whoop_recovery and
// whoop_sleep for one user, plus its own record of what was already sent.
//
// Secrets (supabase secrets set ...), never in code or logs:
//   RESEND_API_KEY   Resend key with "Sending access" only
//   DIGEST_TO        recipient; must be the Resend account's own address
//   DIGEST_USER_ID   the Dimer user id (users.id) whose data is sent
//
// Deploy with --no-verify-jwt: pg_cron has no session. Callers must instead
// present the random secret that migration 007 generated in Vault; the public
// app key is not enough. Logs hold only step names and status codes.
import { createClient } from 'npm:@supabase/supabase-js@2.105.1'
import { buildEmail, newDays, type RecoveryRow, type SleepRow } from './logic.ts'

const FROM = 'Dimer <onboarding@resend.dev>'
const WINDOW_DAYS = 30

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function fail(step: string, code: unknown): Response {
  console.error('[whoop-digest]', step, 'failed:', String(code ?? 'unknown'))
  return reply({ error: step }, 500)
}

Deno.serve(async (req: Request) => {
  try {
    if (req.method !== 'POST') return reply({ error: 'method' }, 405)
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    const given = req.headers.get('x-digest-secret') ?? ''
    if (!given) return reply({ error: 'unauthorized' }, 401)
    const auth = await admin.rpc('digest_secret_matches', { p_secret: given })
    if (auth.error) return fail('auth_check', auth.error.code)
    if (auth.data !== true) return reply({ error: 'unauthorized' }, 401)

    const apiKey = Deno.env.get('RESEND_API_KEY')
    const to = Deno.env.get('DIGEST_TO')
    const userId = Deno.env.get('DIGEST_USER_ID')
    if (!apiKey || !to || !userId) return fail('config', 'missing_secrets')

    const since = new Date(Date.now() - WINDOW_DAYS * 86400_000).toISOString()
    const sleeps = await admin.from('whoop_sleep')
      .select('cycle_id,sleep_id,start,end,tz_offset,nap,score_state,asleep_milli,sleep_performance_percentage')
      .eq('user_id', userId).eq('nap', false).gte('start', since)
    if (sleeps.error) return fail('read_sleep', sleeps.error.code)
    const cycleIds = [...new Set((sleeps.data ?? []).map((s) => s.cycle_id))]
    if (cycleIds.length === 0) return reply({ sent: 0 })

    const [recoveries, sent] = await Promise.all([
      admin.from('whoop_recovery')
        .select('cycle_id,sleep_id,score_state,recovery_score,resting_heart_rate,hrv_rmssd_milli')
        .eq('user_id', userId).in('cycle_id', cycleIds),
      admin.from('whoop_digest_sent').select('cycle_id').eq('user_id', userId).in('cycle_id', cycleIds),
    ])
    if (recoveries.error) return fail('read_recovery', recoveries.error.code)
    if (sent.error) return fail('read_sent', sent.error.code)

    const days = newDays(
      (recoveries.data ?? []) as RecoveryRow[],
      (sleeps.data ?? []) as SleepRow[],
      (sent.data ?? []).map((r) => r.cycle_id),
    )
    const email = buildEmail(days)
    if (!email) return reply({ sent: 0 })

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        // A retry within 24h of the same days can't send twice.
        'Idempotency-Key': `dimer-digest-${days[0].date}-${days[days.length - 1].date}-${days.length}`,
      },
      body: JSON.stringify({ from: FROM, to: [to], ...email }),
    })
    // The status only: Resend's error text can include the address.
    await res.body?.cancel()
    if (!res.ok) return fail('send', res.status)

    const { error } = await admin.from('whoop_digest_sent')
      .upsert(days.map((d) => ({ user_id: userId, cycle_id: d.cycleId })), { onConflict: 'user_id,cycle_id' })
    if (error) return fail('record_sent', error.code)
    return reply({ sent: days.length })
  } catch (e) {
    return fail('unexpected', e instanceof Error ? e.name : 'error')
  }
})

// Pure logic for the daily sleep and recovery email (no Deno APIs, so Jest can test it).

export const SUBJECT = 'Dimer daily: sleep and recovery'

export interface RecoveryRow {
  cycle_id: number
  sleep_id: string | null
  score_state: string
  recovery_score: number | null
  resting_heart_rate: number | null
  hrv_rmssd_milli: number | null
}

export interface SleepRow {
  cycle_id: number
  sleep_id: string
  start: string
  end: string
  tz_offset: string | null
  nap: boolean
  score_state: string
  asleep_milli: number | null
  sleep_performance_percentage: number | null
}

export interface DigestDay {
  /** For recording what was sent; never put in the email. */
  cycleId: number
  date: string
  line: string
}

/** The day this sleep belongs to: sleep start + 12h in its own offset, the same rule the app uses for a cycle. */
export function sleepDate(startIso: string, tzOffset: string | null): string {
  const m = tzOffset ? /^([+-])(\d{2}):?(\d{2})$/.exec(tzOffset) : null
  const mins = m ? (Number(m[2]) * 60 + Number(m[3])) * (m[1] === '-' ? -1 : 1) : 0
  return new Date(new Date(startIso).getTime() + 12 * 3600_000 + mins * 60_000).toISOString().slice(0, 10)
}

function num(n: number | null, unit = ''): string {
  return n === null ? 'n/a' : `${Math.round(n)}${unit}`
}

function hours(milli: number | null): string {
  if (milli === null) return 'n/a'
  const mins = Math.round(milli / 60_000)
  return `${Math.floor(mins / 60)}h ${mins % 60}m`
}

export function formatLine(date: string, r: RecoveryRow, s: SleepRow): string {
  return [
    `${date}: Recovery ${num(r.recovery_score, '%')}`,
    `HRV ${num(r.hrv_rmssd_milli, ' ms')}`,
    `Resting HR ${num(r.resting_heart_rate, ' bpm')}`,
    `Sleep ${hours(s.asleep_milli)}`,
    `Sleep performance ${num(s.sleep_performance_percentage, '%')}`,
  ].join(' | ')
}

function nightFor(r: RecoveryRow, sleeps: SleepRow[]): SleepRow | null {
  const nights = sleeps.filter((s) => s.cycle_id === r.cycle_id && !s.nap)
  const span = (s: SleepRow) => new Date(s.end).getTime() - new Date(s.start).getTime()
  return nights.find((s) => s.sleep_id === r.sleep_id) ?? nights.sort((a, b) => span(b) - span(a))[0] ?? null
}

/**
 * Days not emailed yet, oldest first. A day waits until Whoop has finished
 * scoring both its recovery and its sleep, so each is sent once, complete.
 */
export function newDays(recoveries: RecoveryRow[], sleeps: SleepRow[], sentCycleIds: number[]): DigestDay[] {
  const sent = new Set(sentCycleIds)
  const out: DigestDay[] = []
  for (const r of recoveries) {
    if (sent.has(r.cycle_id) || r.score_state === 'PENDING_SCORE') continue
    const s = nightFor(r, sleeps)
    if (!s || s.score_state === 'PENDING_SCORE') continue
    if (r.recovery_score === null && s.asleep_milli === null) continue
    const date = sleepDate(s.start, s.tz_offset)
    out.push({ cycleId: r.cycle_id, date, line: formatLine(date, r, s) })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}

/** The email, or null when there is nothing new to send. */
export function buildEmail(days: DigestDay[]): { subject: string; text: string } | null {
  if (days.length === 0) return null
  return { subject: SUBJECT, text: days.map((d) => d.line).join('\n') + '\n' }
}

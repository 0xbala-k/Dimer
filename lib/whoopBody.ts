import type { WhoopRecoveryRow, WhoopSleepRow } from './types'

// Whoop v2 records, limited to the fields we store:
// https://api.prod.whoop.com/developer/doc/openapi.json (Recovery, Sleep)
export type RecoveryRecord = {
  cycle_id?: number
  sleep_id?: string
  score_state?: string
  score?: {
    recovery_score?: number
    resting_heart_rate?: number
    hrv_rmssd_milli?: number
    spo2_percentage?: number
    skin_temp_celsius?: number
  }
}

export type SleepRecord = {
  id?: string
  cycle_id?: number
  start?: string
  end?: string
  timezone_offset?: string
  nap?: boolean
  score_state?: string
  score?: {
    sleep_performance_percentage?: number
    sleep_efficiency_percentage?: number
    sleep_consistency_percentage?: number
    respiratory_rate?: number
    stage_summary?: {
      total_in_bed_time_milli?: number
      total_light_sleep_time_milli?: number
      total_slow_wave_sleep_time_milli?: number
      total_rem_sleep_time_milli?: number
    }
    sleep_needed?: {
      baseline_milli?: number
      need_from_sleep_debt_milli?: number
      need_from_recent_strain_milli?: number
      /** Zero or negative: recent naps reduce the need. */
      need_from_recent_nap_milli?: number
    }
  }
}

type ScoreState = WhoopRecoveryRow['score_state']

/** Null when any part is missing, so a partial record never looks like a short night. */
function sum(...parts: (number | undefined)[]): number | null {
  let total = 0
  for (const p of parts) {
    if (typeof p !== 'number') return null
    total += p
  }
  return total
}

export function toRecoveryRow(rec: RecoveryRecord, userId: string): WhoopRecoveryRow | null {
  if (rec.cycle_id == null) return null
  const sc = rec.score
  return {
    user_id: userId,
    cycle_id: rec.cycle_id,
    sleep_id: rec.sleep_id ?? null,
    score_state: (rec.score_state as ScoreState) ?? 'PENDING_SCORE',
    recovery_score: sc?.recovery_score ?? null,
    resting_heart_rate: sc?.resting_heart_rate ?? null,
    hrv_rmssd_milli: sc?.hrv_rmssd_milli ?? null,
    spo2_percentage: sc?.spo2_percentage ?? null,
    skin_temp_celsius: sc?.skin_temp_celsius ?? null,
  }
}

export function toSleepRow(rec: SleepRecord, userId: string): WhoopSleepRow | null {
  if (!rec.id || rec.cycle_id == null || !rec.start || !rec.end) return null
  const stages = rec.score?.stage_summary
  const need = rec.score?.sleep_needed
  return {
    user_id: userId,
    sleep_id: rec.id,
    cycle_id: rec.cycle_id,
    start: rec.start,
    end: rec.end,
    tz_offset: rec.timezone_offset ?? null,
    nap: rec.nap ?? false,
    score_state: (rec.score_state as ScoreState) ?? 'PENDING_SCORE',
    sleep_performance_percentage: rec.score?.sleep_performance_percentage ?? null,
    sleep_efficiency_percentage: rec.score?.sleep_efficiency_percentage ?? null,
    sleep_consistency_percentage: rec.score?.sleep_consistency_percentage ?? null,
    respiratory_rate: rec.score?.respiratory_rate ?? null,
    in_bed_milli: stages?.total_in_bed_time_milli ?? null,
    asleep_milli: sum(
      stages?.total_light_sleep_time_milli,
      stages?.total_slow_wave_sleep_time_milli,
      stages?.total_rem_sleep_time_milli,
    ),
    sleep_needed_milli: sum(
      need?.baseline_milli,
      need?.need_from_sleep_debt_milli,
      need?.need_from_recent_strain_milli,
      need?.need_from_recent_nap_milli,
    ),
  }
}

/** The night's sleep for a cycle: the one its recovery used, else the longest. Never a nap. */
export function mainSleep(sleeps: WhoopSleepRow[], recovery: WhoopRecoveryRow | null): WhoopSleepRow | null {
  const nights = sleeps.filter((s) => !s.nap)
  const linked = nights.find((s) => s.sleep_id === recovery?.sleep_id)
  if (linked) return linked
  const span = (s: WhoopSleepRow) => new Date(s.end).getTime() - new Date(s.start).getTime()
  return nights.reduce<WhoopSleepRow | null>((best, s) => (!best || span(s) > span(best) ? s : best), null)
}

/** Whoop's own bands: green 67-100, yellow 34-66, red 0-33. */
export function recoveryZone(score: number): 'green' | 'yellow' | 'red' {
  const n = Math.round(score)
  return n >= 67 ? 'green' : n >= 34 ? 'yellow' : 'red'
}

/** "7h 12m" */
export function durationText(milli: number): string {
  const mins = Math.round(milli / 60_000)
  return `${Math.floor(mins / 60)}h ${mins % 60}m`
}

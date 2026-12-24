import { supabase } from './supabase'
import { ensureUserRow } from './auth'
import { fetchCyclesPage, fetchRecoveryPage, fetchSleepPage, getValidAccessToken, WhoopScopeError } from './whoop'
import { toCycleRow } from './whoopCycles'
import { toRecoveryRow, toSleepRow } from './whoopBody'
import type { WhoopCycleRow, WhoopRecoveryRow, WhoopSleepRow } from './types'

const DAY_MS = 86400_000

/** Where to start fetching: the oldest unfinished stored cycle, else the newest stored one, else recent history. */
export function syncFromIso(
  stored: Pick<WhoopCycleRow, 'start' | 'end' | 'score_state'>[],
  earliestLogIso: string | null,
  now: Date,
): string {
  const t = (iso: string) => new Date(iso).getTime()
  const newestStart = stored.length > 0 ? Math.max(...stored.map((c) => t(c.start))) : -Infinity
  const cutoff = now.getTime() - 7 * DAY_MS
  const unfinished = stored.filter((c) => {
    const s = t(c.start)
    if (s < cutoff) return false
    // An open cycle followed by a newer stored one is stale, not unfinished.
    if (c.end === null) return s >= newestStart
    return c.score_state === 'PENDING_SCORE'
  })
  if (unfinished.length > 0) {
    return new Date(Math.min(...unfinished.map((c) => t(c.start)))).toISOString()
  }
  if (stored.length > 0) {
    return new Date(Math.max(...stored.map((c) => t(c.start)))).toISOString()
  }
  const floor = now.getTime() - 30 * DAY_MS
  const from = earliestLogIso ? Math.max(t(earliestLogIso), floor) : floor
  return new Date(from).toISOString()
}

/** Dedupe by cycle_id, keeping the last occurrence (Postgres rejects a batch that hits one row twice). */
export function dedupeByCycleId<T extends { cycle_id: number }>(rows: T[]): T[] {
  return dedupeBy(rows, (r) => r.cycle_id)
}

function dedupeBy<T>(rows: T[], key: (row: T) => string | number): T[] {
  const m = new Map<string | number, T>()
  for (const r of rows) m.set(key(r), r)
  return [...m.values()]
}

/** Follows next_token through any of Whoop's paged collections. */
export async function fetchAllSince<T>(
  startIso: string,
  fetchPage: (startIso: string, nextToken?: string) => Promise<{ records: T[]; next_token?: string | null }>,
  maxPages = 40,
): Promise<T[]> {
  const out: T[] = []
  let token: string | undefined
  for (let i = 0; i < maxPages; i++) {
    const page = await fetchPage(startIso, token)
    out.push(...page.records)
    if (!page.next_token || page.records.length === 0) break
    token = page.next_token
  }
  return out
}

type Listeners = Set<() => void>

function subscribe(set: Listeners, cb: () => void): () => void {
  set.add(cb)
  return () => { set.delete(cb) }
}

const cycleListeners: Listeners = new Set()
const bodyListeners: Listeners = new Set()

/** Subscribe to successful cycle syncs (fired after the upsert). Returns an unsubscribe. */
export function onCyclesSynced(cb: () => void): () => void {
  return subscribe(cycleListeners, cb)
}

/** Subscribe to recovery/sleep syncs, including ones that found Whoop needs reconnecting. */
export function onBodySynced(cb: () => void): () => void {
  return subscribe(bodyListeners, cb)
}

let bodyNeedsReconnect = false

/** True when Whoop refused recovery or sleep on the last sync: the user must reconnect to grant them. */
export function getBodyNeedsReconnect(): boolean {
  return bodyNeedsReconnect
}

const isRow = <T>(r: T | null): r is T => r !== null

type StoredCycle = Pick<WhoopCycleRow, 'cycle_id' | 'start' | 'end' | 'score_state'>

/** Returns the cycles known after the sync (stored and fresh), and the earliest food log. */
async function syncCycleRows(userId: string): Promise<{ cycles: StoredCycle[]; earliestLog: string | null }> {
  const [storedRes, logRes] = await Promise.all([
    supabase.from('whoop_cycles').select('cycle_id,start,end,score_state').eq('user_id', userId)
      .order('start', { ascending: false }).limit(60),
    supabase.from('food_logs').select('logged_at').eq('user_id', userId)
      .order('logged_at', { ascending: true }).limit(1),
  ])
  if (storedRes.error) throw storedRes.error
  if (logRes.error) throw logRes.error
  const stored = (storedRes.data ?? []) as StoredCycle[]
  const earliestLog = logRes.data?.[0]?.logged_at ?? null
  const records = await fetchAllSince(syncFromIso(stored, earliestLog, new Date()), fetchCyclesPage)
  const rows = dedupeByCycleId(records.map((r) => toCycleRow(r, userId)).filter(isRow))
  if (rows.length > 0) {
    const { error } = await supabase.from('whoop_cycles').upsert(rows, { onConflict: 'user_id,cycle_id' })
    if (error) throw error
    cycleListeners.forEach((cb) => cb())
  }
  return { cycles: dedupeByCycleId<StoredCycle>([...stored, ...rows]), earliestLog }
}

async function syncRecovery(userId: string, cycles: StoredCycle[], earliestLog: string | null): Promise<void> {
  const { data, error } = await supabase.from('whoop_recovery').select('cycle_id,score_state').eq('user_id', userId)
    .order('cycle_id', { ascending: false }).limit(60)
  if (error) throw error
  // A recovery has no times of its own; it belongs to the start of its cycle.
  const startOf = new Map(cycles.map((c) => [c.cycle_id, c.start]))
  const stored = ((data ?? []) as Pick<WhoopRecoveryRow, 'cycle_id' | 'score_state'>[]).flatMap((r) => {
    const start = startOf.get(r.cycle_id)
    return start ? [{ start, end: start, score_state: r.score_state }] : []
  })
  const records = await fetchAllSince(syncFromIso(stored, earliestLog, new Date()), fetchRecoveryPage)
  const rows = dedupeByCycleId(records.map((r) => toRecoveryRow(r, userId)).filter(isRow))
  if (rows.length === 0) return
  const res = await supabase.from('whoop_recovery').upsert(rows, { onConflict: 'user_id,cycle_id' })
  if (res.error) throw res.error
}

async function syncSleep(userId: string, earliestLog: string | null): Promise<void> {
  const { data, error } = await supabase.from('whoop_sleep').select('start,end,score_state').eq('user_id', userId)
    .order('start', { ascending: false }).limit(60)
  if (error) throw error
  const stored = (data ?? []) as Pick<WhoopSleepRow, 'start' | 'end' | 'score_state'>[]
  const records = await fetchAllSince(syncFromIso(stored, earliestLog, new Date()), fetchSleepPage)
  const rows = dedupeBy(records.map((r) => toSleepRow(r, userId)).filter(isRow), (r) => r.sleep_id)
  if (rows.length === 0) return
  const res = await supabase.from('whoop_sleep').upsert(rows, { onConflict: 'user_id,sleep_id' })
  if (res.error) throw res.error
}

async function run(): Promise<void> {
  try {
    if (!(await getValidAccessToken())) return
    const userId = await ensureUserRow()
    const { cycles, earliestLog } = await syncCycleRows(userId)
    // Independent of each other, and unable to undo the cycle sync above.
    const results = await Promise.allSettled([
      syncRecovery(userId, cycles, earliestLog),
      syncSleep(userId, earliestLog),
    ])
    const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))
    const refused = errors.some((e) => e instanceof WhoopScopeError)
    // Any other failure (offline, server error) says nothing about scopes: keep the last answer.
    if (refused) bodyNeedsReconnect = true
    else if (errors.length === 0) bodyNeedsReconnect = false
    for (const e of errors) {
      if (!(e instanceof WhoopScopeError)) console.error('[cycleSync] recovery/sleep failed:', e)
    }
    bodyListeners.forEach((cb) => cb())
  } catch (e) {
    console.error('[cycleSync] failed:', e)
  }
}

let inFlight: Promise<void> | null = null

/** Single-flight: concurrent callers share one run. Never throws. */
export function syncCycles(): Promise<void> {
  if (!inFlight) {
    inFlight = run().finally(() => {
      inFlight = null
    })
  }
  return inFlight
}

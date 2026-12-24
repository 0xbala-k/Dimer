// Runs the real sync and Whoop client against a fake proxy and database.
const mockInvoke = jest.fn()
const mockDb: Record<string, any[]> = {}
const mockUpserts: { table: string; rows: any[]; onConflict: string }[] = []
const mockReadErrors: Record<string, any> = {}

jest.mock('../lib/supabase', () => ({
  supabase: {
    functions: { invoke: (...a: any[]) => mockInvoke(...a) },
    from: (table: string) => {
      const q: any = {
        select: () => q, eq: () => q, order: () => q,
        limit: async () => ({ data: mockDb[table] ?? [], error: mockReadErrors[table] ?? null }),
        upsert: async (rows: any[], o: any) => { mockUpserts.push({ table, rows, onConflict: o.onConflict }); return { error: null } },
      }
      return q
    },
  },
}))
jest.mock('../lib/auth', () => ({ ensureUserRow: async () => 'u1' }))
jest.mock('../lib/storage', () => ({
  storage: {
    getItem: async (k: string) => (k === 'whoop_expires_at' ? String(Date.now() + 3600_000) : 'tok'),
    setItem: async () => {}, removeItem: async () => {},
  },
}))

import { getBodyNeedsReconnect, onBodySynced, onCyclesSynced, syncCycles } from '../lib/cycleSync'
import { fetchRecoveryPage, fetchSleepPage, WhoopAuthError, WhoopScopeError } from '../lib/whoop'

const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600_000).toISOString()
const cycle = { id: 5, start: iso(10), end: null, timezone_offset: '+05:30', score_state: 'SCORED', score: { kilojoule: 4184, strain: 5 } }
const recovery = { cycle_id: 5, sleep_id: 's1', score_state: 'SCORED', score: { recovery_score: 70, resting_heart_rate: 50, hrv_rmssd_milli: 60 } }
const sleep = (id: string) => ({ id, cycle_id: 5, start: iso(10), end: iso(2), nap: false, score_state: 'PENDING_SCORE' })

type Reply = { status: number; body?: any }
let replies: Record<string, (params: URLSearchParams) => Reply>
let paths: string[]

beforeEach(() => {
  for (const k of Object.keys(mockDb)) delete mockDb[k]
  for (const k of Object.keys(mockReadErrors)) delete mockReadErrors[k]
  mockUpserts.length = 0
  paths = []
  replies = {
    '/cycle': () => ({ status: 200, body: { records: [cycle] } }),
    '/recovery': () => ({ status: 200, body: { records: [recovery] } }),
    '/activity/sleep': () => ({ status: 200, body: { records: [sleep('s1')] } }),
  }
  mockInvoke.mockReset().mockImplementation(async (_fn: string, { body }: any) => {
    paths.push(body.path)
    const [path, query] = body.path.split('?')
    return { data: replies[path](new URLSearchParams(query)), error: null }
  })
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

const tables = () => mockUpserts.map((u) => u.table).sort()

describe('page requests', () => {
  it('asks for 25 records from the start time and passes the token', async () => {
    await fetchRecoveryPage('2026-12-01T00:00:00.000Z')
    await fetchSleepPage('2026-12-01T00:00:00.000Z', 'a/b=')
    expect(paths).toEqual([
      '/recovery?start=2026-12-01T00%3A00%3A00.000Z&limit=25',
      '/activity/sleep?start=2026-12-01T00%3A00%3A00.000Z&limit=25&nextToken=a%2Fb%3D',
    ])
  })
  it.each([401, 403])('turns %i into a scope error, not an auth error', async (status) => {
    replies['/recovery'] = replies['/activity/sleep'] = () => ({ status })
    for (const fetchPage of [fetchRecoveryPage, fetchSleepPage]) {
      const e = await fetchPage('x').catch((err) => err)
      expect(e).toBeInstanceOf(WhoopScopeError)
      expect(e).not.toBeInstanceOf(WhoopAuthError)
    }
  })
})

describe('recovery and sleep sync', () => {
  it('upserts cycles, then recovery and sleep, on their primary keys', async () => {
    await syncCycles()
    expect(mockUpserts[0].table).toBe('whoop_cycles')
    expect(mockUpserts.find((u) => u.table === 'whoop_recovery')).toMatchObject({ onConflict: 'user_id,cycle_id', rows: [{ user_id: 'u1', cycle_id: 5, recovery_score: 70 }] })
    expect(mockUpserts.find((u) => u.table === 'whoop_sleep')).toMatchObject({ onConflict: 'user_id,sleep_id', rows: [{ user_id: 'u1', sleep_id: 's1', cycle_id: 5 }] })
    expect(getBodyNeedsReconnect()).toBe(false)
  })

  it('follows next_token and drops repeats', async () => {
    replies['/activity/sleep'] = (p) => ({
      status: 200,
      body: p.get('nextToken') ? { records: [sleep('s2'), sleep('s3')] } : { records: [sleep('s1'), sleep('s2')], next_token: 't' },
    })
    await syncCycles()
    expect(mockUpserts.find((u) => u.table === 'whoop_sleep')!.rows.map((r) => r.sleep_id)).toEqual(['s1', 's2', 's3'])
  })

  it('backfills 30 days on the first run even when cycles are up to date', async () => {
    mockDb.whoop_cycles = [{ cycle_id: 5, start: iso(10), end: null, score_state: 'SCORED' }]
    await syncCycles()
    const from = (path: string) => Date.parse(new URLSearchParams(paths.find((p) => p.startsWith(path))!.split('?')[1]).get('start')!)
    const daysAgo = (t: number) => (Date.now() - t) / 86400_000
    expect(daysAgo(from('/cycle'))).toBeLessThan(1)
    expect(daysAgo(from('/recovery'))).toBeCloseTo(30, 1)
    expect(daysAgo(from('/activity/sleep'))).toBeCloseTo(30, 1)
  })

  it('resumes recovery from the oldest pending one, using its cycle start', async () => {
    const pendingStart = iso(60)
    mockDb.whoop_cycles = [
      { cycle_id: 5, start: iso(10), end: null, score_state: 'SCORED' },
      { cycle_id: 4, start: iso(35), end: iso(10), score_state: 'SCORED' },
      { cycle_id: 3, start: pendingStart, end: iso(35), score_state: 'SCORED' },
    ]
    mockDb.whoop_recovery = [{ cycle_id: 4, score_state: 'SCORED' }, { cycle_id: 3, score_state: 'PENDING_SCORE' }]
    await syncCycles()
    expect(paths.find((p) => p.startsWith('/recovery'))).toContain(encodeURIComponent(pendingStart))
  })
})

describe('reconnect case', () => {
  it.each([401, 403])('%i: cycles still sync, reconnect is flagged, and a later sync clears it', async (status) => {
    const ok = { ...replies }
    replies['/recovery'] = replies['/activity/sleep'] = () => ({ status })
    const cyclesCb = jest.fn()
    const bodyCb = jest.fn()
    const offs = [onCyclesSynced(cyclesCb), onBodySynced(bodyCb)]
    await expect(syncCycles()).resolves.toBeUndefined()
    expect(tables()).toEqual(['whoop_cycles'])
    expect(cyclesCb).toHaveBeenCalledTimes(1)
    expect(bodyCb).toHaveBeenCalledTimes(1)
    expect(getBodyNeedsReconnect()).toBe(true)

    replies = ok
    await syncCycles()
    expect(getBodyNeedsReconnect()).toBe(false)
    offs.forEach((off) => off())
  })

  it('a server error is not a reconnect, and does not block the other one', async () => {
    replies['/recovery'] = () => ({ status: 500 })
    await syncCycles()
    expect(tables()).toEqual(['whoop_cycles', 'whoop_sleep'])
    expect(getBodyNeedsReconnect()).toBe(false)
  })

  it('missing tables (migration 006 not applied) leave cycles working', async () => {
    mockReadErrors.whoop_recovery = mockReadErrors.whoop_sleep = { code: 'PGRST205', message: 'no table' }
    await expect(syncCycles()).resolves.toBeUndefined()
    expect(tables()).toEqual(['whoop_cycles'])
    expect(getBodyNeedsReconnect()).toBe(false)
  })
})

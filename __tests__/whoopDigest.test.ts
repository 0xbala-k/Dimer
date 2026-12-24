import { buildEmail, newDays, sleepDate, type RecoveryRow, type SleepRow } from '../supabase/functions/whoop-digest/logic'

const rec = (cycle_id: number, over: Partial<RecoveryRow> = {}): RecoveryRow => ({
  cycle_id, sleep_id: `s${cycle_id}`, score_state: 'SCORED',
  recovery_score: 67.2, resting_heart_rate: 52, hrv_rmssd_milli: 61.6, ...over,
})
const sleep = (cycle_id: number, start: string, over: Partial<SleepRow> = {}): SleepRow => ({
  cycle_id, sleep_id: `s${cycle_id}`, start, end: new Date(Date.parse(start) + 8 * 3600_000).toISOString(),
  tz_offset: '+05:30', nap: false, score_state: 'SCORED', asleep_milli: 27415794, sleep_performance_percentage: 88.4, ...over,
})
// 11:30 pm on Dec 22 in India
const NIGHT = '2026-12-22T18:00:00.000Z'
const NEXT = '2026-12-23T18:00:00.000Z'

describe('daily digest', () => {
  it('writes one line with exactly the agreed numbers, under a fixed subject', () => {
    expect(buildEmail(newDays([rec(987654)], [sleep(987654, NIGHT)], []))).toEqual({
      subject: 'Dimer daily: sleep and recovery',
      text: '2026-12-23: Recovery 67% | HRV 62 ms | Resting HR 52 bpm | Sleep 7h 37m | Sleep performance 88%\n',
    })
  })
  it('lists several new days oldest first', () => {
    const text = buildEmail(newDays([rec(2), rec(1)], [sleep(2, NEXT), sleep(1, NIGHT)], []))!.text
    expect(text.trim().split('\n').map((l) => l.slice(0, 10))).toEqual(['2026-12-23', '2026-12-24'])
  })
  it('sends nothing when every day was already sent', () => {
    expect(buildEmail(newDays([rec(1)], [sleep(1, NIGHT)], [1]))).toBeNull()
    expect(buildEmail([])).toBeNull()
  })
  it('waits for days Whoop is still scoring or that have no sleep yet', () => {
    const pending = { score_state: 'PENDING_SCORE' }
    expect(newDays([rec(1, pending)], [sleep(1, NIGHT)], [])).toEqual([])
    expect(newDays([rec(1)], [sleep(1, NIGHT, pending)], [])).toEqual([])
    expect(newDays([rec(1)], [], [])).toEqual([])
  })
  it('shows n/a for a missing number, and skips a day with none', () => {
    const none = { score_state: 'UNSCORABLE', recovery_score: null, resting_heart_rate: null, hrv_rmssd_milli: null }
    expect(newDays([rec(1, none)], [sleep(1, NIGHT)], [])[0].line)
      .toBe('2026-12-23: Recovery n/a | HRV n/a | Resting HR n/a | Sleep 7h 37m | Sleep performance 88%')
    expect(newDays([rec(1, none)], [sleep(1, NIGHT, { asleep_milli: null, sleep_performance_percentage: null })], [])).toEqual([])
  })
  it('never uses a nap', () => {
    const nap = sleep(1, NIGHT, { sleep_id: 'nap', nap: true, asleep_milli: 1 })
    expect(newDays([rec(1, { sleep_id: 'nap' })], [nap], [])).toEqual([])
    expect(newDays([rec(1)], [nap, sleep(1, NIGHT)], [])[0].line).toContain('Sleep 7h 37m')
  })
  it('dates a night by the morning, in the local offset', () => {
    expect(sleepDate('2026-12-23T07:00:00.000Z', '-08:00')).toBe('2026-12-23') // 11 pm Dec 22
    expect(sleepDate('2026-12-23T09:00:00.000Z', '-08:00')).toBe('2026-12-23') // 1 am Dec 23
    expect(sleepDate(NIGHT, '+05:30')).toBe('2026-12-23')
  })
})

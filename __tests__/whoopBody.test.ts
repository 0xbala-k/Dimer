import { durationText, mainSleep, recoveryZone, toRecoveryRow, toSleepRow, type SleepRecord } from '../lib/whoopBody'

// Records shaped like the examples in Whoop's v2 OpenAPI spec.
const recovery = {
  cycle_id: 93845, sleep_id: '123e4567-e89b-12d3-a456-426614174000', user_id: 10129,
  created_at: '2022-04-24T11:25:44.774Z', updated_at: '2022-04-24T14:25:44.774Z', score_state: 'SCORED',
  score: { user_calibrating: false, recovery_score: 44, resting_heart_rate: 64, hrv_rmssd_milli: 31.813562, spo2_percentage: 95.6875, skin_temp_celsius: 33.7 },
}
const sleep: SleepRecord = {
  id: 'ecfc6a15-4661-442f-a9a4-f160dd7afae8', cycle_id: 93845, nap: false, score_state: 'SCORED',
  start: '2022-04-24T02:25:44.774Z', end: '2022-04-24T10:25:44.774Z', timezone_offset: '-05:00',
  score: {
    stage_summary: { total_in_bed_time_milli: 30272735, total_light_sleep_time_milli: 14905851, total_slow_wave_sleep_time_milli: 6630370, total_rem_sleep_time_milli: 5879573 },
    sleep_needed: { baseline_milli: 27395716, need_from_sleep_debt_milli: 352230, need_from_recent_strain_milli: 208595, need_from_recent_nap_milli: -12312 },
    respiratory_rate: 16.11328125, sleep_performance_percentage: 98, sleep_consistency_percentage: 90, sleep_efficiency_percentage: 91.69533848,
  },
}

describe('toRecoveryRow', () => {
  it('maps a scored recovery', () => {
    expect(toRecoveryRow(recovery, 'u1')).toEqual({
      user_id: 'u1', cycle_id: 93845, sleep_id: recovery.sleep_id, score_state: 'SCORED',
      recovery_score: 44, resting_heart_rate: 64, hrv_rmssd_milli: 31.813562, spo2_percentage: 95.6875, skin_temp_celsius: 33.7,
    })
  })
  it('keeps a pending recovery with null scores', () => {
    expect(toRecoveryRow({ cycle_id: 1, sleep_id: 's', score_state: 'PENDING_SCORE' }, 'u1'))
      .toMatchObject({ cycle_id: 1, score_state: 'PENDING_SCORE', recovery_score: null, spo2_percentage: null })
  })
  it('drops a record without a cycle', () => {
    expect(toRecoveryRow({ sleep_id: 's' }, 'u1')).toBeNull()
  })
})

describe('toSleepRow', () => {
  it('maps a scored sleep, summing stages and sleep need', () => {
    expect(toSleepRow(sleep, 'u1')).toEqual({
      user_id: 'u1', sleep_id: sleep.id, cycle_id: 93845, start: sleep.start, end: sleep.end, tz_offset: '-05:00', nap: false, score_state: 'SCORED',
      sleep_performance_percentage: 98, sleep_efficiency_percentage: 91.69533848, sleep_consistency_percentage: 90,
      respiratory_rate: 16.11328125, in_bed_milli: 30272735,
      asleep_milli: 14905851 + 6630370 + 5879573,
      sleep_needed_milli: 27395716 + 352230 + 208595 - 12312,
    })
  })
  it('leaves scores null, not zero, before scoring', () => {
    expect(toSleepRow({ ...sleep, score_state: 'PENDING_SCORE', score: undefined }, 'u1'))
      .toMatchObject({ asleep_milli: null, sleep_needed_milli: null, in_bed_milli: null, sleep_performance_percentage: null })
  })
  it('drops records without an id, cycle or times', () => {
    expect(toSleepRow({ ...sleep, id: undefined }, 'u')).toBeNull()
    expect(toSleepRow({ ...sleep, cycle_id: undefined }, 'u')).toBeNull()
    expect(toSleepRow({ ...sleep, end: undefined }, 'u')).toBeNull()
  })
})

describe('mainSleep', () => {
  const row = (id: string, hours: number, nap = false) =>
    toSleepRow({ ...sleep, id, nap, end: new Date(Date.parse(sleep.start!) + hours * 3600_000).toISOString() }, 'u')!
  const rec = (sleepId: string) => toRecoveryRow({ ...recovery, sleep_id: sleepId }, 'u')
  it('skips naps, even a longer one', () => {
    expect(mainSleep([row('nap', 9, true), row('night', 6)], null)?.sleep_id).toBe('night')
    expect(mainSleep([row('nap', 2, true)], null)).toBeNull()
  })
  it('prefers the sleep the recovery used, else the longest', () => {
    expect(mainSleep([row('a', 3), row('b', 6)], rec('a'))?.sleep_id).toBe('a')
    expect(mainSleep([row('a', 3), row('b', 6)], rec('gone'))?.sleep_id).toBe('b')
  })
})

describe('display helpers', () => {
  it("uses Whoop's recovery bands", () => {
    expect([0, 33, 34, 66, 67, 100].map(recoveryZone)).toEqual(['red', 'red', 'yellow', 'yellow', 'green', 'green'])
  })
  it('formats durations without a 60-minute remainder', () => {
    expect(durationText(27415794)).toBe('7h 37m')
    expect(durationText(8 * 3600_000 - 1000)).toBe('8h 0m')
  })
})

import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { supabase } from '../lib/supabase'
import { getBodyNeedsReconnect, onBodySynced } from '../lib/cycleSync'
import { mainSleep } from '../lib/whoopBody'
import type { WhoopRecoveryRow, WhoopSleepRow } from '../lib/types'

export interface WhoopBody {
  recovery: WhoopRecoveryRow | null
  /** The night's sleep; naps are left out. */
  sleep: WhoopSleepRow | null
}

const EMPTY: WhoopBody = { recovery: null, sleep: null }

async function loadBody(cycleId: number): Promise<WhoopBody> {
  const [rec, sl] = await Promise.all([
    supabase.from('whoop_recovery').select('*').eq('cycle_id', cycleId).maybeSingle(),
    supabase.from('whoop_sleep').select('*').eq('cycle_id', cycleId).eq('nap', false),
  ])
  if (rec.error) throw rec.error
  if (sl.error) throw sl.error
  const recovery = (rec.data as WhoopRecoveryRow | null) ?? null
  return { recovery, sleep: mainSleep((sl.data ?? []) as WhoopSleepRow[], recovery) }
}

/** The newest cycle at or after dayStart, so yesterday's numbers never pass for today's. */
async function currentCycleId(dayStart: string): Promise<number | null> {
  const { data, error } = await supabase.from('whoop_cycles').select('cycle_id')
    .gte('start', dayStart).order('start', { ascending: false }).limit(1)
  if (error) throw error
  return data?.[0]?.cycle_id ?? null
}

/**
 * Reads on mount, on return to the foreground, and after each recovery/sleep
 * sync. A failed read only logs: this is extra to calories and must not add
 * errors to the screen.
 */
function useBody(key: string | null, load: () => Promise<WhoopBody>): WhoopBody & { needsReconnect: boolean } {
  const [state, setState] = useState<{ key: string | null; body: WhoopBody }>({ key: null, body: EMPTY })
  const [needsReconnect, setNeedsReconnect] = useState(getBodyNeedsReconnect)
  const reqId = useRef(0)
  const loadRef = useRef(load)
  loadRef.current = load

  const read = useCallback(() => {
    const id = ++reqId.current
    setNeedsReconnect(getBodyNeedsReconnect())
    if (key === null) return
    loadRef.current()
      .then((body) => { if (id === reqId.current) setState({ key, body }) })
      .catch((e) => console.error('[useWhoopBody] read failed:', e))
  }, [key])

  useEffect(() => {
    read()
    const off = onBodySynced(read)
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') read() })
    return () => { reqId.current++; off(); sub.remove() }
  }, [read])

  // Never show one day's numbers under another while the new ones load.
  return { ...(state.key === key ? state.body : EMPTY), needsReconnect }
}

/** Recovery and last night's sleep for the current day. */
export function useTodayBody(dayStart: string | null) {
  return useBody(dayStart, async () => {
    const id = await currentCycleId(dayStart!)
    return id === null ? EMPTY : loadBody(id)
  })
}

/** Recovery and sleep for one stored cycle (History). */
export function useCycleBody(cycleId: number | null) {
  return useBody(cycleId === null ? null : String(cycleId), () => loadBody(cycleId!))
}

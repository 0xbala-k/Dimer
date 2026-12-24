import { View, Text, StyleSheet } from 'react-native'
import { GlassCard } from './GlassCard'
import { colors, fonts, spacing } from '../lib/theme'
import { durationText, recoveryZone } from '../lib/whoopBody'
import type { WhoopRecoveryRow, WhoopSleepRow } from '../lib/types'

interface Props {
  recovery: WhoopRecoveryRow | null
  sleep: WhoopSleepRow | null
}

const ZONE_COLOR = { green: colors.fiber, yellow: colors.ringAmber, red: colors.danger }

const rounded = (n: number | null | undefined) => (n == null ? '—' : String(Math.round(n)))

function pendingText(row: { score_state: string } | null): string {
  if (!row) return 'No data yet'
  return row.score_state === 'PENDING_SCORE' ? 'Whoop is scoring' : 'Not scored'
}

/** Recovery %, HRV and resting HR beside the night's sleep. Renders nothing without data. */
export function RecoverySleep({ recovery, sleep }: Props) {
  if (!recovery && !sleep) return null
  const score = recovery?.recovery_score ?? null
  const asleep = sleep?.asleep_milli ?? null
  return (
    <GlassCard style={s.card}>
      <View style={s.col}>
        <Text style={s.label}>RECOVERY</Text>
        <Text style={[s.value, score !== null && { color: ZONE_COLOR[recoveryZone(score)] }]}>
          {score === null ? '—' : `${Math.round(score)}%`}
        </Text>
        <Text style={s.detail}>
          {score === null
            ? pendingText(recovery)
            : `HRV ${rounded(recovery?.hrv_rmssd_milli)} ms · RHR ${rounded(recovery?.resting_heart_rate)}`}
        </Text>
      </View>
      <View style={s.divider} />
      <View style={s.col}>
        <Text style={s.label}>SLEEP</Text>
        <Text style={s.value}>{asleep === null ? '—' : durationText(asleep)}</Text>
        <Text style={s.detail}>
          {asleep === null ? pendingText(sleep) : `${rounded(sleep?.sleep_performance_percentage)}% performance`}
        </Text>
      </View>
    </GlassCard>
  )
}

const s = StyleSheet.create({
  card: { flexDirection: 'row', marginHorizontal: spacing.lg, marginBottom: spacing.md },
  col: { flex: 1, alignItems: 'center' },
  label: { fontFamily: fonts.label, fontSize: 9, color: colors.textDim, letterSpacing: 1.5 },
  value: { fontFamily: fonts.mono, fontSize: 20, color: colors.text, marginTop: 2 },
  detail: { fontFamily: fonts.label, fontSize: 10, color: colors.text, opacity: 0.7, marginTop: 2 },
  divider: { width: 1, backgroundColor: colors.cardBorder, marginVertical: 4 },
})

import { useState } from 'react'
import { View, Text, TextInput, Pressable, StyleSheet } from 'react-native'
import { haptics, NotificationFeedbackType } from '../lib/haptics'
import { showAlert } from '../lib/alert'
import { supabase } from '../lib/supabase'
import { ensureUserRow } from '../lib/auth'
import { colors, fonts, radii, spacing } from '../lib/theme'
import { GlassCard } from './GlassCard'
import type { FoodResult } from '../lib/types'
import { localDateString } from '../lib/date'
import { roundNutrition } from '../lib/nutrition'
import { saveErrorMessage } from '../lib/saveError'
import type { MealValues } from '../lib/savedMeals'
import { itemsFromResult, itemValues, setItemCalories, setItemGrams, sumItems, type EditableItem } from '../lib/mealItems'

// Exported for unit testing
export function scaleByServing(
  base: Pick<FoodResult, 'calories' | 'protein' | 'carbs' | 'fats' | 'fiber'>,
  newGrams: number,
  originalGrams: number
): typeof base {
  if (originalGrams === 0) return base
  const ratio = newGrams / originalGrams
  return {
    calories: Math.round(base.calories * ratio),
    protein: Math.round(base.protein * ratio * 10) / 10,
    carbs: Math.round(base.carbs * ratio * 10) / 10,
    fats: Math.round(base.fats * ratio * 10) / 10,
    fiber: Math.round(base.fiber * ratio * 10) / 10,
  }
}

interface Props {
  result: FoodResult
  inputMethod: 'photo' | 'text' | 'restaurant' | 'barcode'
  onSaved: () => void
  onRetake: () => void
  onSaveMeal?: (values: MealValues, source: Props['inputMethod'], raw: Record<string, unknown>) => Promise<void>
}

interface EditableFields {
  name: string
  calories: number
  protein: number
  carbs: number
  fats: number
  fiber: number
}

export function ConfirmFoodCard({ result, inputMethod, onSaved, onRetake, onSaveMeal }: Props) {
  const DEFAULT_GRAMS = 100
  const [servingGrams, setServingGrams] = useState(DEFAULT_GRAMS)
  // Rounded up front so the card shows e.g. 0.8 g rather than 0.8050965834116 g.
  const [fields, setFields] = useState<EditableFields>(() => ({
    name: result.name,
    ...roundNutrition({
      calories: result.calories,
      protein: result.protein,
      carbs: result.carbs,
      fats: result.fats,
      fiber: result.fiber,
    }),
  }))
  // Photo results come itemized with weights: those items are edited one by
  // one and the totals follow them. Other results have no items to edit.
  const [items, setItems] = useState<EditableItem[] | null>(() => itemsFromResult(result))
  // An optional follow-up question; answering it sets one item's grams.
  const question = items && result.question && result.question.item < items.length ? result.question : null
  const [answer, setAnswer] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [mealState, setMealState] = useState<'idle' | 'saving' | 'saved'>('idle')

  const totals = items ? sumItems(items) : null
  /** What gets saved: the item totals when there are items, else the edited fields. */
  const current: EditableFields = totals
    ? { name: fields.name, calories: totals.calories, protein: totals.protein, carbs: totals.carbs, fats: totals.fats, fiber: totals.fiber }
    : fields
  /** The result as returned, plus the items as the user left them (kept for checking estimates later). */
  const raw = (items
    ? { ...result, edited_ingredients: items.map(itemValues), ...(question ? { question_answer: answer } : {}) }
    : result) as unknown as Record<string, unknown>

  function editItem(index: number, change: (item: EditableItem) => EditableItem) {
    setItems((list) => list && list.map((item, i) => (i === index ? change(item) : item)))
  }

  function chooseAnswer(index: number) {
    if (!question) return
    const grams = question.answers[index].grams
    editItem(question.item, (it) => setItemGrams(it, grams))
    setAnswer(index)
  }

  async function handleSaveMeal() {
    if (!onSaveMeal) return
    setMealState('saving')
    try {
      await onSaveMeal(
        { ...current, name: current.name.trim() || result.name },
        inputMethod,
        raw,
      )
      haptics.notification(NotificationFeedbackType.Success)
      setMealState('saved')
    } catch (e) {
      console.error('[ConfirmFoodCard] save meal failed:', e)
      showAlert('Failed to save meal', saveErrorMessage(e))
      setMealState('idle')
    }
  }

  function changeServing(delta: number) {
    const next = Math.max(10, servingGrams + delta)
    const scaled = scaleByServing(fields, next, servingGrams)
    setServingGrams(next)
    setFields(f => ({ ...f, ...scaled }))
  }

  async function handleSave() {
    setSaving(true)
    try {
      const today = localDateString()
      // food_logs.user_id references users(id): make sure that row exists.
      const userId = await ensureUserRow()
      const values = roundNutrition(current)
      const { error } = await supabase.from('food_logs').insert({
        user_id: userId,
        date: today,
        source: inputMethod,
        name: values.name.trim() || result.name,
        calories: values.calories,
        protein: values.protein,
        carbs: values.carbs,
        fats: values.fats,
        fiber: values.fiber,
        raw_response: raw,
      })
      if (error) throw error

      haptics.notification(NotificationFeedbackType.Success)
      onSaved()
    } catch (e) {
      console.error('[ConfirmFoodCard] save failed:', e)
      showAlert('Failed to save', saveErrorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const MACRO_ITEMS: { key: keyof EditableFields; label: string; color: string }[] = [
    { key: 'protein', label: 'Protein', color: colors.protein },
    { key: 'carbs',   label: 'Carbs',   color: colors.carbs },
    { key: 'fats',    label: 'Fat',     color: colors.fat },
    { key: 'fiber',   label: 'Fiber',   color: colors.fiber },
  ]

  return (
    <View style={s.container}>
      {/* Dish name + calories */}
      <GlassCard style={s.headerCard}>
        <TextInput
          style={s.nameInput}
          value={fields.name}
          onChangeText={(v) => setFields(f => ({ ...f, name: v }))}
          placeholderTextColor={colors.textDim}
        />
        <View style={s.kcalRow}>
          {totals ? (
            <Text style={s.kcalInput} accessibilityLabel={`${totals.calories} kcal total`}>{totals.calories}</Text>
          ) : (
            <TextInput
              style={s.kcalInput}
              value={String(fields.calories)}
              keyboardType="numeric"
              onChangeText={(v) => setFields(f => ({ ...f, calories: Number(v) || 0 }))}
              placeholderTextColor={colors.textDim}
            />
          )}
          <Text style={s.kcalUnit}>kcal{totals ? ` · ${totals.grams} g` : ''}</Text>
        </View>
        <Text style={s.sourceBadge}>{result.source.toUpperCase()} · {(result.confidence ?? 'unknown').toUpperCase()} CONFIDENCE</Text>
      </GlassCard>

      {/* Macros grid */}
      <GlassCard>
        <View style={s.macroGrid}>
          {MACRO_ITEMS.map(({ key, label, color }) => (
            <View key={key} style={s.macroItem}>
              <Text style={s.macroLabel}>{label}</Text>
              {totals ? (
                <Text style={[s.macroValue, { color }]}>{current[key]}</Text>
              ) : (
                <TextInput
                  style={[s.macroValue, { color }]}
                  value={String(fields[key])}
                  keyboardType="decimal-pad"
                  onChangeText={(v) => setFields(f => ({ ...f, [key]: Number(v) || 0 }))}
                  placeholderTextColor={colors.textDim}
                />
              )}
              <Text style={s.macroUnit}>g</Text>
            </View>
          ))}
        </View>
      </GlassCard>

      {question && (
        <GlassCard style={s.questionCard}>
          <Text style={s.questionText}>{question.text}</Text>
          <View style={s.answerRow}>
            {question.answers.map((a, i) => (
              <Pressable
                key={i}
                style={({ pressed }) => [s.answerBtn, answer === i && s.answerBtnOn, pressed && { opacity: 0.7 }]}
                onPress={() => chooseAnswer(i)}
                accessibilityRole="button"
                accessibilityState={{ selected: answer === i }}
                accessibilityLabel={`${a.label}, sets ${items![question.item].name} to ${a.grams} grams`}
              >
                <Text style={[s.answerText, answer === i && s.answerTextOn]}>{a.label}</Text>
              </Pressable>
            ))}
          </View>
        </GlassCard>
      )}

      {items ? (
        <GlassCard>
          <Text style={s.servingLabel}>ITEMS · EDIT GRAMS OR KCAL</Text>
          {items.map((item, i) => {
            const v = itemValues(item)
            return (
              <View key={i} style={s.itemRow}>
                <View style={s.itemNameCol}>
                  <Text style={s.itemName} numberOfLines={2}>{item.name}</Text>
                  {item.visibility === 'assumed' && <Text style={s.itemTag}>assumed, not visible</Text>}
                </View>
                <View style={s.itemField}>
                  <TextInput
                    style={s.itemInput}
                    value={v.grams ? String(v.grams) : ''}
                    placeholder="0"
                    keyboardType="number-pad"
                    selectTextOnFocus
                    onChangeText={(t) => editItem(i, (it) => setItemGrams(it, Number(t.replace(/[^0-9]/g, '')) || 0))}
                    placeholderTextColor={colors.textDim}
                    accessibilityLabel={`${item.name} grams`}
                  />
                  <Text style={s.itemUnit}>g</Text>
                </View>
                <View style={s.itemField}>
                  <TextInput
                    style={[s.itemInput, { color: colors.primary }, !v.grams && s.disabledInput]}
                    value={v.grams ? String(v.calories) : '0'}
                    keyboardType="number-pad"
                    selectTextOnFocus
                    editable={v.grams > 0}
                    onChangeText={(t) => editItem(i, (it) => setItemCalories(it, Number(t.replace(/[^0-9]/g, '')) || 0))}
                    placeholderTextColor={colors.textDim}
                    accessibilityLabel={`${item.name} calories`}
                  />
                  <Text style={s.itemUnit}>kcal</Text>
                </View>
              </View>
            )
          })}
        </GlassCard>
      ) : (
      /* Serving size */
      <GlassCard>
        <View style={s.servingRow}>
          <View>
            <Text style={s.servingLabel}>SERVING SIZE</Text>
            <Text style={s.servingValue}>{servingGrams}g</Text>
          </View>
          <View style={s.servingButtons}>
            {[-25, -10, +10, +25].map((delta) => (
              <Pressable
                key={delta}
                style={({ pressed }) => [s.servingBtn, pressed && { opacity: 0.7 }]}
                onPress={() => changeServing(delta)}
              >
                <Text style={s.servingBtnText}>{delta > 0 ? `+${delta}` : delta}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </GlassCard>
      )}

      {result.notes && (
        <GlassCard style={s.noteCard}>
          <Text style={s.noteText}>{result.notes}</Text>
        </GlassCard>
      )}

      {/* Action buttons */}
      <View style={s.actions}>
        <Pressable style={({ pressed }) => [s.retakeBtn, pressed && { opacity: 0.7 }]} onPress={onRetake}>
          <Text style={s.retakeText}>Retake</Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => [s.saveBtn, pressed && { opacity: 0.85 }, saving && { opacity: 0.6 }]}
          onPress={handleSave}
          disabled={saving}
        >
          <Text style={s.saveText}>{saving ? 'Saving…' : 'Save to Log →'}</Text>
        </Pressable>
      </View>
      {onSaveMeal && (
        <Pressable
          style={({ pressed }) => [s.saveMealBtn, pressed && { opacity: 0.7 }, mealState !== 'idle' && { opacity: 0.6 }]}
          onPress={handleSaveMeal}
          disabled={mealState !== 'idle'}
          accessibilityLabel="Save to my saved meals"
        >
          <Text style={s.saveMealText}>
            {mealState === 'saving' ? 'Saving…' : mealState === 'saved' ? 'Saved to Meals ✓' : '☆ Save Meal'}
          </Text>
        </Pressable>
      )}
    </View>
  )
}

const s = StyleSheet.create({
  container: { gap: 10 },
  headerCard: { gap: 4 },
  nameInput: { fontFamily: fonts.bodyMedium, fontSize: 16, color: colors.text, padding: 0 },
  kcalRow: { flexDirection: 'row', alignItems: 'baseline', gap: 4, marginTop: 4 },
  kcalInput: { fontFamily: fonts.mono, fontSize: 28, color: colors.primary, padding: 0 },
  kcalUnit: { fontFamily: fonts.label, fontSize: 12, color: colors.textDim },
  sourceBadge: { fontFamily: fonts.label, fontSize: 9, color: colors.textDim, letterSpacing: 1, marginTop: 4 },
  macroGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  macroItem: { flex: 1, minWidth: '40%', gap: 2 },
  macroLabel: { fontFamily: fonts.label, fontSize: 9, color: colors.textDim, letterSpacing: 1.5, textTransform: 'uppercase' },
  macroValue: { fontFamily: fonts.mono, fontSize: 18, padding: 0 },
  macroUnit: { fontFamily: fonts.label, fontSize: 10, color: colors.textDim },
  servingRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  servingLabel: { fontFamily: fonts.label, fontSize: 9, color: colors.textDim, letterSpacing: 1.5, textTransform: 'uppercase' },
  servingValue: { fontFamily: fonts.mono, fontSize: 18, color: colors.text, marginTop: 2 },
  servingButtons: { flexDirection: 'row', gap: 6 },
  servingBtn: { width: 36, height: 36, borderRadius: radii.sm, backgroundColor: `${colors.primary}10`, borderWidth: 1, borderColor: colors.cardBorder, alignItems: 'center', justifyContent: 'center' },
  servingBtnText: { fontFamily: fonts.mono, fontSize: 11, color: colors.primary },
  questionCard: { gap: 10, borderColor: `${colors.primary}30` },
  questionText: { fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.text, lineHeight: 20 },
  answerRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  answerBtn: { paddingVertical: 9, paddingHorizontal: 14, borderRadius: radii.md, borderWidth: 1, borderColor: colors.cardBorder, backgroundColor: `${colors.primary}08` },
  answerBtnOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  answerText: { fontFamily: fonts.labelSemiBold, fontSize: 12, color: colors.primary },
  answerTextOn: { color: colors.bg },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.cardBorder, marginTop: 4 },
  itemNameCol: { flex: 1, minWidth: 0, gap: 2 },
  itemName: { fontFamily: fonts.body, fontSize: 13, color: colors.text },
  itemTag: { fontFamily: fonts.label, fontSize: 9, color: colors.textDim, letterSpacing: 0.5 },
  itemField: { flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 0 },
  // Fixed width: on web a TextInput otherwise takes the browser's default input width.
  itemInput: { fontFamily: fonts.mono, fontSize: 15, color: colors.text, width: 58, textAlign: 'right', paddingVertical: 6, paddingHorizontal: 6, borderRadius: radii.sm, backgroundColor: `${colors.primary}08`, borderWidth: 1, borderColor: colors.cardBorder },
  itemUnit: { fontFamily: fonts.label, fontSize: 10, color: colors.textDim, width: 26 },
  disabledInput: { opacity: 0.4 },
  noteCard: { backgroundColor: `${colors.carbs}08`, borderColor: `${colors.carbs}15` },
  noteText: { fontFamily: fonts.body, fontSize: 11, color: colors.carbs, lineHeight: 16 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  retakeBtn: { flex: 0.6, padding: 13, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.cardBorder, borderRadius: radii.md, alignItems: 'center' },
  retakeText: { fontFamily: fonts.labelSemiBold, fontSize: 11, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 1 },
  saveBtn: { flex: 1.4, padding: 13, backgroundColor: colors.primary, borderRadius: radii.md, alignItems: 'center', shadowColor: colors.primary, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.3, shadowRadius: 8 },
  saveMealBtn: { padding: 12, borderWidth: 1, borderColor: `${colors.primary}30`, backgroundColor: `${colors.primary}08`, borderRadius: radii.md, alignItems: 'center' },
  saveMealText: { fontFamily: fonts.labelSemiBold, fontSize: 11, color: colors.primary, textTransform: 'uppercase', letterSpacing: 1 },
  saveText: { fontFamily: fonts.labelSemiBold, fontSize: 11, color: colors.bg, textTransform: 'uppercase', letterSpacing: 1 },
})

import type { FoodResult } from './types'
import { round1, type NutritionFields } from './nutrition'

/**
 * One item of a photo-analyzed meal, as the confirm card edits it. Nutrition
 * is stored per gram, unrounded, so changing grams rescales from exact values:
 * typing "1" on the way to "150" doesn't round away the item's calories.
 */
export interface EditableItem {
  name: string
  grams: number
  kcalPerG: number
  proteinPerG: number
  carbsPerG: number
  fatsPerG: number
  fiberPerG: number
  visibility?: 'visible' | 'assumed'
}

export interface ItemValues extends NutritionFields {
  name: string
  grams: number
  visibility?: 'visible' | 'assumed'
}

const nonNeg = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0)

/**
 * The editable items of a result, or null when it has no per-item weights
 * (text, restaurant and barcode results), which keep the serving-size control.
 */
export function itemsFromResult(result: FoodResult): EditableItem[] | null {
  const list = result.ingredients ?? []
  if (list.length === 0 || !list.every((i) => typeof i.grams === 'number' && i.grams > 0)) return null
  return list.map((i) => {
    const g = i.grams as number
    return {
      name: i.name,
      grams: Math.round(g),
      kcalPerG: nonNeg(i.calories) / g,
      proteinPerG: nonNeg(i.protein) / g,
      carbsPerG: nonNeg(i.carbs) / g,
      fatsPerG: nonNeg(i.fats) / g,
      fiberPerG: nonNeg(i.fiber) / g,
      visibility: i.visibility,
    }
  })
}

/** Rounded values shown on the card: whole kcal, macros to 0.1 g. */
export function itemValues(item: EditableItem): ItemValues {
  const g = item.grams
  return {
    name: item.name,
    grams: g,
    calories: Math.round(item.kcalPerG * g),
    protein: round1(item.proteinPerG * g),
    carbs: round1(item.carbsPerG * g),
    fats: round1(item.fatsPerG * g),
    fiber: round1(item.fiberPerG * g),
    visibility: item.visibility,
  }
}

/** New weight: calories and macros follow it, at the item's per-gram values. */
export function setItemGrams(item: EditableItem, grams: number): EditableItem {
  return { ...item, grams: Math.round(nonNeg(grams)) }
}

/**
 * New calories for the item at its current weight. Macros are left alone; the
 * new kcal-per-gram carries into later weight changes. Ignored at 0 g, where
 * calories have no per-gram meaning (set the weight first).
 */
export function setItemCalories(item: EditableItem, calories: number): EditableItem {
  if (item.grams <= 0) return item
  return { ...item, kcalPerG: nonNeg(calories) / item.grams }
}

/** Meal totals: the sum of the values shown per item, so the card adds up. */
export function sumItems(items: EditableItem[]): NutritionFields & { grams: number } {
  const v = items.map(itemValues)
  const add = (k: keyof NutritionFields | 'grams') => v.reduce((a, i) => a + i[k], 0)
  return {
    calories: Math.round(add('calories')),
    protein: round1(add('protein')),
    carbs: round1(add('carbs')),
    fats: round1(add('fats')),
    fiber: round1(add('fiber')),
    grams: Math.round(add('grams')),
  }
}

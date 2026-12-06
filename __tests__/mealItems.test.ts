import { itemsFromResult, itemValues, setItemCalories, setItemGrams, sumItems } from '../lib/mealItems'
import type { FoodResult } from '../lib/types'

const result = (ingredients: FoodResult['ingredients']): FoodResult => ({
  name: 'Curry and rice', calories: 0, protein: 0, carbs: 0, fats: 0, fiber: 0, ingredients, source: 'claude',
})
const rice = { name: 'rice', grams: 200, calories: 260, protein: 5.4, carbs: 56, fats: 0.6, fiber: 0.8, visibility: 'visible' as const }
const curry = { name: 'chicken curry', grams: 250, calories: 400, protein: 30, carbs: 12, fats: 25, fiber: 3, visibility: 'visible' as const }

describe('itemsFromResult', () => {
  it('turns photo items into editable items that show the same values', () => {
    const items = itemsFromResult(result([rice, curry]))!
    expect(items.map(itemValues)).toEqual([rice, curry])
  })

  it('returns null when items have no weights (text, restaurant, barcode results)', () => {
    expect(itemsFromResult(result([]))).toBeNull()
    expect(itemsFromResult(result([{ name: 'x', calories: 100, protein: 1, carbs: 1, fats: 1, fiber: 0 }]))).toBeNull()
    expect(itemsFromResult(result([rice, { ...curry, grams: 0 }]))).toBeNull()
  })
})

describe('setItemGrams', () => {
  it('rescales calories and every macro in proportion', () => {
    const [item] = itemsFromResult(result([rice]))!
    expect(itemValues(setItemGrams(item, 150))).toEqual({ ...rice, grams: 150, calories: 195, protein: 4.1, carbs: 42, fats: 0.5, fiber: 0.6 })
  })

  it('keeps full precision through intermediate keystrokes', () => {
    const [item] = itemsFromResult(result([curry]))!
    // Typing "175" passes through 1 g and 17 g on the way.
    const typed = [1, 17, 175].reduce((it, g) => setItemGrams(it, g), item)
    expect(itemValues(typed).calories).toBe(280) // 175 × 1.6 kcal/g
  })

  it('clamps nonsense to 0 g, and the item comes back when a weight is typed again', () => {
    const [item] = itemsFromResult(result([rice]))!
    const zero = setItemGrams(item, NaN)
    expect(itemValues(zero)).toMatchObject({ grams: 0, calories: 0 })
    expect(itemValues(setItemGrams(zero, 100)).calories).toBe(130)
  })
})

describe('setItemCalories', () => {
  it('changes calories without touching grams or macros', () => {
    const [item] = itemsFromResult(result([rice]))!
    expect(itemValues(setItemCalories(item, 300))).toEqual({ ...rice, calories: 300 })
  })

  it('carries the corrected kcal per gram into later weight changes', () => {
    const [item] = itemsFromResult(result([rice]))!
    expect(itemValues(setItemGrams(setItemCalories(item, 300), 100)).calories).toBe(150)
  })

  it('is ignored at 0 g', () => {
    const [item] = itemsFromResult(result([rice]))!
    const zero = setItemGrams(item, 0)
    expect(setItemCalories(zero, 500)).toBe(zero)
  })
})

describe('sumItems', () => {
  it('adds up exactly what each row shows', () => {
    const items = itemsFromResult(result([rice, curry]))!
    expect(sumItems(items)).toEqual({ calories: 660, protein: 35.4, carbs: 68, fats: 25.6, fiber: 3.8, grams: 450 })
  })

  it('follows an edit to one item', () => {
    const [a, b] = itemsFromResult(result([rice, curry]))!
    expect(sumItems([setItemGrams(a, 100), b]).calories).toBe(130 + 400)
  })
})

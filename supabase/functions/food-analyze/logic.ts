// supabase/functions/food-analyze/logic.ts
//
// Pure request parsing, prompt building and result shaping for food-analyze,
// kept free of Deno APIs so Jest and the accuracy eval (scripts/eval) can use it.

export const MAX_IMAGES = 4
/** Base64 characters per image (~5 MB decoded); Claude allows 10 MB base64. */
export const MAX_IMAGE_CHARS = 7_000_000
/** The dish name is a short label ("chicken curry and rice"), not a recipe. */
export const MAX_DISH_NAME = 100

export type AnalyzeInput =
  | {
      ok: true
      mode: 'photo' | 'text'
      images: string[]
      text: string | null
      description: string | undefined
      dishName: string | undefined
    }
  | { ok: false }

/**
 * Accepts the original shapes ({ mode: 'photo', data } with one base64 JPEG,
 * { mode: 'text', data }), the multi-photo shape ({ mode: 'photo', images }),
 * and an optional `dishName` the user typed for a photo.
 */
export function parseAnalyzeInput(body: unknown): AnalyzeInput {
  const b = (body ?? {}) as Record<string, unknown>
  const { mode, data, images, description, dishName } = b
  if (mode !== 'photo' && mode !== 'text') return { ok: false }
  if (description !== undefined && typeof description !== 'string') return { ok: false }
  if (dishName !== undefined && typeof dishName !== 'string') return { ok: false }
  const name = typeof dishName === 'string' ? dishName.trim().slice(0, MAX_DISH_NAME) || undefined : undefined

  if (mode === 'text') {
    if (images !== undefined || typeof data !== 'string') return { ok: false }
    return { ok: true, mode, images: [], text: data, description, dishName: undefined }
  }

  let list: unknown[]
  if (images !== undefined) {
    if (!Array.isArray(images)) return { ok: false }
    list = images
  } else if (typeof data === 'string') {
    list = [data]
  } else {
    return { ok: false }
  }
  if (list.length < 1 || list.length > MAX_IMAGES) return { ok: false }
  if (!list.every((x) => typeof x === 'string' && x.length > 0 && x.length <= MAX_IMAGE_CHARS)) {
    return { ok: false }
  }
  return { ok: true, mode, images: list as string[], text: null, description, dishName: name }
}

// ── Photo analysis ──────────────────────────────────────────────────────────

export const PHOTO_MODEL = 'claude-sonnet-5-5'

/**
 * Multiplier applied to every item's grams after the model answers: the median
 * true/estimated weight ratio on the eval's 60-dish dev split (see
 * scripts/eval/food-photo/README.md). With a dish name the model leans toward
 * standard servings and ran ~5% heavy; photo-only estimates showed no bias.
 * Re-fit both whenever the prompt or model changes.
 */
export const PORTION_CALIBRATION = { withDishName: 0.95, photoOnly: 1 } as const

export function portionCalibration(dishName: string | undefined): number {
  return dishName?.trim() ? PORTION_CALIBRATION.withDishName : PORTION_CALIBRATION.photoOnly
}

export const PHOTO_SYSTEM = `You estimate the nutrition of a meal from photos for a calorie tracker. Portion size is where estimates usually go wrong, so spend most of your effort on weights.

Identify the items:
- If the user gives a dish name, use it to identify the items and their usual composition (a "bacon cheeseburger" is a bun, a beef patty, cheese, bacon and sauce; "chicken curry and rice" is chicken, curry sauce with its oil, and rice). The photo decides what is actually there and how much.
- Split mixed dishes into their main parts. Include sauces, dressings, toppings and drinks you can see.
- Cooking fat: for fried, roasted or sautéed food, use reference values for that cooked form (e.g. USDA "fried" or "roasted"), which already include the fat it absorbed. Don't add a separate oil item for it; that counts the fat twice.
- Add a separate fat item, marked "assumed", only for fat on top of the food that its reference values don't cover: dressing on a salad, butter on bread or vegetables, oil pooled on the plate, a creamy or oily sauce. Keep it modest: a drizzle or pat is 5-10 g, a dressed side salad 10-15 g of dressing.

Estimate each item's weight in grams, as served:
1. Set the scale from reference objects: dinner plate 26 cm across (many cafeteria and side plates are 20-23 cm), cereal bowl 15 cm and about 400 ml to the brim, fork 19 cm, knife 22 cm, teaspoon 14 cm, chopsticks 23 cm, adult palm 8-9 cm wide, 355 ml can 12 cm tall and 6.6 cm across, coffee mug about 350 ml, phone about 15 cm long. Pick the size that fits what you see; with no reference object, assume a 26 cm plate.
2. Measure each item against that scale: its footprint in cm and its thickness. Food piles are domed and full of gaps, so the average thickness is much less than the peak height. Turn the volume into grams with a sensible density (leafy greens 0.1-0.3 g/ml, chopped raw vegetables and fruit 0.5-0.7, cooked rice or pasta 0.7-0.9, meat and fish 1.0-1.1, mashed or dense food 1.0-1.1).
3. Sanity-check against standard servings: 1 cup cooked rice 160 g; cooked chicken breast 120-170 g; burger patty (quarter-pound raw) 85-95 g cooked; slice of a 14" pizza 100-110 g; medium fries 115 g; slice of bread 30-40 g; large egg 50 g; restaurant pasta 250-350 g cooked; a side salad 60-100 g. Use the dish name to choose between restaurant and home-style servings. When what you see and the standard serving disagree, go with what you see.
4. Visual estimates usually come out too high: food looks bigger than it is, and plates are often smaller than they look. Estimate the amount that is actually on the plate, not a generous serving.

Set "under_other_food" to true for an item when part of it is hidden under or spread beneath another item (rice under curry, sauce pooled below meat), so its amount can't be fully seen.

Give one weight per item, your single best estimate in whole grams. For each item also give nutrition per 100 g as served (cooked values for cooked food), from standard references such as USDA, with kcal consistent with the macros (protein 4, carbs 4, fat 9 kcal/g).

If the photos show no food, return an empty items list and say so in notes.`

const num = { type: 'number' } as const
export const PHOTO_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'items', 'confidence', 'notes'],
  properties: {
    name: { type: 'string', description: "short dish name; the user's name when they gave one" },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'portion_basis', 'grams', 'kcal_per_100g', 'protein_per_100g', 'carbs_per_100g', 'fat_per_100g', 'fiber_per_100g', 'visibility', 'under_other_food'],
        properties: {
          name: { type: 'string' },
          portion_basis: { type: 'string', description: 'brief: size against the reference object, thickness, density, e.g. "12x8 cm, ~1.5 cm thick, 0.8 g/ml"' },
          grams: num,
          kcal_per_100g: num,
          protein_per_100g: num,
          carbs_per_100g: num,
          fat_per_100g: num,
          fiber_per_100g: num,
          visibility: { type: 'string', enum: ['visible', 'assumed'] },
          under_other_food: { type: 'boolean', description: 'part of this item is hidden under or spread beneath another item' },
        },
      },
    },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    notes: { type: 'string', description: 'one short sentence on the main uncertainty, e.g. hidden oil or portion depth' },
  },
} as const

type Block =
  | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }
  | { type: 'text'; text: string }

const image = (data: string): Block => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })

/**
 * User-turn content for a photo analysis. `dishName` and `description` are
 * user text: they stay in the user turn, quoted, never in the system prompt.
 */
export function buildPhotoContent(
  images: string[],
  opts: { dishName?: string; description?: string } = {},
): Block[] {
  const dish = opts.dishName?.trim().slice(0, MAX_DISH_NAME)
  const hint = opts.description?.trim().slice(0, 500)
  const lines: string[] = []
  const blocks: Block[] = []

  if (images.length === 1) {
    blocks.push(image(images[0]))
    lines.push('Estimate the nutrition of the meal in this photo.')
  } else {
    images.forEach((data, i) => {
      blocks.push({ type: 'text', text: `Image ${i + 1}:` })
      blocks.push(image(data))
    })
    lines.push(
      `These ${images.length} images all show ONE meal. Analyze them together and return a single entry for that one meal.`,
      '- Some images may be order screenshots or receipts (for example from a delivery or office-lunch app). Read the dish name, size and every modifier from them as text, including removals (e.g. "NO mac salad") and substitutions (e.g. "sub chili pineapple"), and build the items from that.',
      '- Use photos of the actual food to judge portion size. If there is no food photo, use the standard portion for the ordered item.',
      '- Do not count an item twice when it appears in both a screenshot and a photo.',
      '- Name the meal after the ordered dish when a screenshot names it.',
    )
  }
  if (dish) lines.push(`The user calls this dish: "${dish}".`)
  if (hint) lines.push(`The user's note about it: "${hint}".`)
  blocks.push({ type: 'text', text: lines.join('\n') })
  return blocks
}

/** The Messages API request body for a photo analysis. */
export function buildPhotoRequest(images: string[], opts: { dishName?: string; description?: string } = {}) {
  return {
    model: PHOTO_MODEL,
    max_tokens: 16000,
    system: PHOTO_SYSTEM,
    output_config: { effort: 'high', format: { type: 'json_schema', schema: PHOTO_SCHEMA } },
    messages: [{ role: 'user', content: buildPhotoContent(images, opts) }],
  }
}

export interface ModelItem {
  name: string
  portion_basis?: string
  grams: number
  kcal_per_100g: number
  protein_per_100g: number
  carbs_per_100g: number
  fat_per_100g: number
  fiber_per_100g: number
  visibility: 'visible' | 'assumed'
  under_other_food?: boolean
}

export interface PhotoItem {
  name: string
  grams: number
  calories: number
  protein: number
  carbs: number
  fats: number
  fiber: number
  visibility: 'visible' | 'assumed'
  underOtherFood: boolean
}

const r1 = (x: number) => Math.round(x * 10) / 10
const finite = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0)

/**
 * Per-100 g values with impossible numbers repaired. The model occasionally
 * slips a unit (the eval saw scrambled eggs at 1,300 g fat per 100 g while its
 * kcal was right): a macro over 100 g per 100 g is re-derived from the kcal and
 * the other macros. kcal is capped at pure fat's 900 per 100 g.
 */
export function sanePer100(i: ModelItem) {
  const kcal = Math.min(finite(i.kcal_per_100g), 900)
  let p = finite(i.protein_per_100g)
  let c = finite(i.carbs_per_100g)
  let f = finite(i.fat_per_100g)
  const fiber = Math.min(finite(i.fiber_per_100g), 100)
  if (f > 100) f = Math.max(0, (kcal - 4 * Math.min(p, 100) - 4 * Math.min(c, 100)) / 9)
  if (p > 100) p = Math.max(0, (kcal - 4 * c - 9 * f) / 4)
  if (c > 100) c = Math.max(0, (kcal - 4 * p - 9 * f) / 4)
  return { kcal, protein: Math.min(p, 100), carbs: Math.min(c, 100), fat: Math.min(f, 100), fiber }
}

/**
 * Turns the model's per-item grams and per-100 g values into the result the
 * app shows. Grams are calibrated, then every total is summed in code from the
 * items, so the card's numbers always add up and the model never picks a total.
 */
export function photoResultFromModel(
  parsed: { name?: string; items?: ModelItem[]; confidence?: string; notes?: string },
  calibration: number,
) {
  const items: PhotoItem[] = (parsed.items ?? []).map((i) => {
    const grams = Math.round(finite(i.grams) * calibration)
    const v = sanePer100(i)
    const per = (x: number) => (x * grams) / 100
    return {
      name: String(i.name ?? 'Item'),
      grams,
      calories: Math.round(per(v.kcal)),
      protein: r1(per(v.protein)),
      carbs: r1(per(v.carbs)),
      fats: r1(per(v.fat)),
      fiber: r1(per(v.fiber)),
      visibility: i.visibility === 'assumed' ? 'assumed' : 'visible',
      underOtherFood: i.under_other_food === true,
    }
  })
  const sum = (k: 'grams' | 'calories' | 'protein' | 'carbs' | 'fats' | 'fiber') =>
    r1(items.reduce((a, i) => a + i[k], 0))
  const confidence = ['high', 'medium', 'low'].includes(parsed.confidence ?? '') ? parsed.confidence : 'low'
  return {
    name: parsed.name || 'Meal',
    calories: Math.round(sum('calories')),
    protein: sum('protein'),
    carbs: sum('carbs'),
    fats: sum('fats'),
    fiber: sum('fiber'),
    grams: Math.round(sum('grams')),
    ingredients: items,
    source: 'claude' as const,
    confidence: confidence as 'high' | 'medium' | 'low',
    notes: parsed.notes || undefined,
    question: portionQuestion(items),
  }
}

// ── Portion question ────────────────────────────────────────────────────────
//
// At most one question per meal, asked by code (the model writes none), about
// the item the model flagged as partly hidden under other food (under_other_food)
// that carries the most kcal. The answer moves that item halfway (geometrically)
// toward the weight its share of the dish implies, so a wrong answer by one step
// changes the item by at most ~1.7x; the other items keep their estimates.

/** Share of the dish's weight each answer stands for. Fitted on the eval's dev split. */
export const PORTION_SHARES = { little: 0.13, third: 0.28, half: 0.53 } as const
export type PortionAnswer = keyof typeof PORTION_SHARES | 'unsure'
/** Answer keys from smallest to largest share; the eval's rough answerer steps along this. */
export const PORTION_ORDER = ['little', 'third', 'half'] as const
export const PORTION_ANSWERS: { key: PortionAnswer; label: string }[] = [
  { key: 'little', label: 'A little' },
  { key: 'third', label: 'About a third' },
  { key: 'half', label: 'About half or more' },
  { key: 'unsure', label: 'Not sure' },
]
/** How far an answer moves the item, in log space: 0 = ignore it, 1 = take it as exact. */
export const ANSWER_WEIGHT = 0.5
/** Item names counted as starch or grain (by name; the model gives no category). */
export const STARCH_GRAIN = /\b(rice|pasta|noodles?|spaghetti|macaroni|penne|quinoa|millet|couscous|bulgur|barley|farro|wheat ?berr(?:y|ies)|oats|oatmeal|grains?|potato(?:es)?|polenta|grits)\b/i
/** Names that contain a starch word but aren't one (rice vinegar, oat milk). */
export const NOT_STARCH = /\b(vinegar|wine|milk|syrup|flour)\b/i
export const isStarchGrain = (name: string) => STARCH_GRAIN.test(name) && !NOT_STARCH.test(name)
/** Ask only when the flagged item carries at least this share of the dish's calories. */
export const MIN_QUESTION_KCAL_SHARE = 0.25

export interface PortionQuestion {
  item: number
  text: string
  answers: { key: PortionAnswer; label: string }[]
}

export function portionQuestion(items: Pick<PhotoItem, 'name' | 'grams' | 'calories' | 'underOtherFood'>[]): PortionQuestion | undefined {
  const total = items.reduce((a, i) => a + i.calories, 0)
  if (items.length < 2 || total <= 0) return undefined
  let best = -1
  items.forEach((it, i) => {
    if (!it.underOtherFood) return
    if (best === -1 || it.calories > items[best].calories) best = i
  })
  if (best === -1 || items[best].calories / total < MIN_QUESTION_KCAL_SHARE) return undefined
  const others = items.reduce((a, it, i) => (i === best ? a : a + it.grams), 0)
  if (others <= 0) return undefined
  return { item: best, text: `About how much of the dish is ${items[best].name}?`, answers: PORTION_ANSWERS }
}

/**
 * Weights after an answer. The answer's share s implies the item weighs
 * s / (1 - s) times the other items' total (which stay as estimated); the item
 * moves ANSWER_WEIGHT of the way there in log space. "Not sure" (or an
 * unusable answer) changes nothing.
 */
export function applyPortionAnswer(
  grams: number[],
  item: number,
  answer: PortionAnswer,
  shares: Record<string, number> = PORTION_SHARES,
  weight = ANSWER_WEIGHT,
): number[] {
  const s = answer === 'unsure' ? undefined : shares[answer]
  if (s === undefined || !(s > 0 && s < 1) || item < 0 || item >= grams.length) return [...grams]
  const others = grams.reduce((a, g, i) => (i === item ? a : a + g), 0)
  if (others <= 0) return [...grams]
  const implied = (others * s) / (1 - s)
  const current = grams[item]
  const next = current > 0 ? Math.exp(weight * Math.log(implied) + (1 - weight) * Math.log(current)) : implied * weight
  return grams.map((g, i) => (i === item ? Math.round(next) : g))
}

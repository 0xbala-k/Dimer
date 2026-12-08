import {
  parseAnalyzeInput,
  buildPhotoContent,
  buildPhotoRequest,
  photoResultFromModel,
  portionCalibration,
  PORTION_CALIBRATION,
  PHOTO_MODEL,
  PHOTO_SCHEMA,
  MAX_IMAGES,
  MAX_DISH_NAME,
  portionQuestion,
  applyPortionAnswer,
  PORTION_SHARES,
  type ModelItem,
} from '../supabase/functions/food-analyze/logic'

describe('parseAnalyzeInput', () => {
  it('accepts the existing single-photo request unchanged', () => {
    const r = parseAnalyzeInput({ mode: 'photo', data: 'abc', description: 'rice bowl' })
    expect(r).toEqual({ ok: true, mode: 'photo', images: ['abc'], text: null, description: 'rice bowl', dishName: undefined })
  })

  it('accepts the existing text request unchanged', () => {
    const r = parseAnalyzeInput({ mode: 'text', data: '2 eggs' })
    expect(r).toEqual({ ok: true, mode: 'text', images: [], text: '2 eggs', description: undefined, dishName: undefined })
  })

  it('accepts up to 4 images', () => {
    const r = parseAnalyzeInput({ mode: 'photo', images: ['a', 'b', 'c', 'd'] })
    expect(r.ok && r.images).toEqual(['a', 'b', 'c', 'd'])
  })

  it.each([
    ['too many images', { mode: 'photo', images: ['a', 'b', 'c', 'd', 'e'] }],
    ['empty image list', { mode: 'photo', images: [] }],
    ['non-string image', { mode: 'photo', images: ['a', 5] }],
    ['empty image string', { mode: 'photo', images: ['a', ''] }],
    ['oversized image', { mode: 'photo', images: ['x'.repeat(7_000_001)] }],
    ['images in text mode', { mode: 'text', images: ['a'] }],
    ['unknown mode', { mode: 'video', data: 'a' }],
    ['non-string description', { mode: 'photo', data: 'a', description: 3 }],
    ['non-string dish name', { mode: 'photo', data: 'a', dishName: ['curry'] }],
    ['nothing to analyze', { mode: 'photo' }],
  ])('rejects %s', (_label, body) => {
    expect(parseAnalyzeInput(body).ok).toBe(false)
  })

  it('trims the dish name and caps its length', () => {
    const r = parseAnalyzeInput({ mode: 'photo', data: 'a', dishName: '  chicken curry and rice  ' })
    expect(r.ok && r.dishName).toBe('chicken curry and rice')
    const long = parseAnalyzeInput({ mode: 'photo', data: 'a', dishName: 'x'.repeat(300) })
    expect(long.ok && long.dishName).toHaveLength(MAX_DISH_NAME)
  })

  it('treats a blank dish name as none', () => {
    const r = parseAnalyzeInput({ mode: 'photo', data: 'a', dishName: '   ' })
    expect(r.ok && r.dishName).toBeUndefined()
  })

  it('caps the limit at 4', () => {
    expect(MAX_IMAGES).toBe(4)
  })
})

describe('buildPhotoContent', () => {
  it('sends one photo followed by the instruction', () => {
    const content = buildPhotoContent(['abc'])
    expect(content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'abc' } },
      { type: 'text', text: 'Estimate the nutrition of the meal in this photo.' },
    ])
  })

  it('passes the dish name in the user turn, quoted', () => {
    const content = buildPhotoContent(['abc'], { dishName: 'bacon cheeseburger' })
    expect(content[1]).toEqual({
      type: 'text',
      text: 'Estimate the nutrition of the meal in this photo.\nThe user calls this dish: "bacon cheeseburger".',
    })
  })

  it('still passes an older client\'s free-text description', () => {
    const content = buildPhotoContent(['abc'], { description: 'extra rice' })
    expect((content[1] as { text: string }).text).toContain('"extra rice"')
  })

  it('sends every image, labelled, with one-meal instructions after them', () => {
    const content = buildPhotoContent(['a', 'b'], { dishName: 'office lunch' })
    const images = content.filter((c) => c.type === 'image')
    expect(images).toHaveLength(2)
    expect(content[0]).toEqual({ type: 'text', text: 'Image 1:' })
    expect(content[2]).toEqual({ type: 'text', text: 'Image 2:' })
    const last = content[content.length - 1]
    expect(last.type).toBe('text')
    const text = (last as { text: string }).text
    expect(text).toMatch(/ONE meal/)
    expect(text).toMatch(/screenshot/i)
    expect(text).toMatch(/portion/i)
    expect(text).toMatch(/single entry/i)
    expect(text).toContain('"office lunch"')
  })
})

describe('buildPhotoRequest', () => {
  it('uses the photo model with the item schema enforced', () => {
    const body = buildPhotoRequest(['abc'], { dishName: 'zzq noodle bowl' })
    expect(body.model).toBe(PHOTO_MODEL)
    expect(PHOTO_MODEL).toBe('claude-sonnet-5-5')
    expect(body.output_config.format).toEqual({ type: 'json_schema', schema: PHOTO_SCHEMA })
    expect(body.system).not.toContain('zzq') // user text never reaches the system prompt
  })

  it('asks for exactly one weight per item, no ranges', () => {
    const item = PHOTO_SCHEMA.properties.items.items
    expect(item.properties.grams).toEqual({ type: 'number' })
    expect(Object.keys(item.properties).some((k) => /min|max|range|size/i.test(k))).toBe(false)
  })
})

describe('photoResultFromModel', () => {
  const item = (over: Partial<ModelItem>): ModelItem => ({
    name: 'rice', grams: 200, kcal_per_100g: 130, protein_per_100g: 2.7, carbs_per_100g: 28, fat_per_100g: 0.3, fiber_per_100g: 0.4, visibility: 'visible', ...over,
  })

  it('computes each item from grams and per-100 g values, and sums the totals in code', () => {
    const r = photoResultFromModel({
      name: 'Chicken and rice',
      items: [item({}), item({ name: 'chicken', grams: 150, kcal_per_100g: 165, protein_per_100g: 31, carbs_per_100g: 0, fat_per_100g: 3.6, fiber_per_100g: 0 })],
      confidence: 'medium',
      notes: 'oil unclear',
    }, 1)
    expect(r.ingredients).toEqual([
      { name: 'rice', grams: 200, calories: 260, protein: 5.4, carbs: 56, fats: 0.6, fiber: 0.8, visibility: 'visible', underOtherFood: false },
      { name: 'chicken', grams: 150, calories: 248, protein: 46.5, carbs: 0, fats: 5.4, fiber: 0, visibility: 'visible', underOtherFood: false },
    ])
    expect(r).toMatchObject({ name: 'Chicken and rice', calories: 508, protein: 51.9, carbs: 56, fats: 6, fiber: 0.8, grams: 350, source: 'claude', confidence: 'medium', notes: 'oil unclear' })
  })

  it('scales every item\'s grams by the calibration before computing nutrition', () => {
    const r = photoResultFromModel({ name: 'x', items: [item({ grams: 200 })], confidence: 'high', notes: '' }, 0.95)
    expect(r.ingredients[0].grams).toBe(190)
    expect(r.calories).toBe(247) // 190 g × 1.30 kcal/g
  })

  it('treats missing or nonsense numbers as zero and an unknown confidence as low', () => {
    const r = photoResultFromModel({ name: '', items: [item({ grams: NaN, kcal_per_100g: -5 })], confidence: 'sure' }, 1)
    expect(r.ingredients[0]).toMatchObject({ grams: 0, calories: 0 })
    expect(r.name).toBe('Meal')
    expect(r.confidence).toBe('low')
  })

  it('repairs a macro over 100 g per 100 g from the item\'s kcal (a unit slip seen in the eval)', () => {
    // Scrambled eggs: 150 kcal, 10 g protein, 2 g carbs per 100 g, fat given as 1300.
    const r = photoResultFromModel({ name: 'eggs', items: [item({ name: 'eggs', grams: 100, kcal_per_100g: 150, protein_per_100g: 10, carbs_per_100g: 2, fat_per_100g: 1300, fiber_per_100g: 0 })], confidence: 'high', notes: '' }, 1)
    expect(r.ingredients[0]).toMatchObject({ calories: 150, protein: 10, carbs: 2, fats: 11.3 })
  })

  it('caps kcal at 900 per 100 g', () => {
    const r = photoResultFromModel({ name: 'oil', items: [item({ grams: 10, kcal_per_100g: 8840 })], confidence: 'high', notes: '' }, 1)
    expect(r.ingredients[0].calories).toBe(90)
  })

  it('returns no items when the model found no food', () => {
    expect(photoResultFromModel({ name: 'n/a', items: [], confidence: 'low', notes: 'no food' }, 1).ingredients).toEqual([])
  })
})

describe('portionCalibration', () => {
  it('uses the dish-name factor only when a name was given', () => {
    expect(portionCalibration('ramen')).toBe(PORTION_CALIBRATION.withDishName)
    expect(portionCalibration(undefined)).toBe(PORTION_CALIBRATION.photoOnly)
    expect(portionCalibration('  ')).toBe(PORTION_CALIBRATION.photoOnly)
  })
})

describe('portion question', () => {
  const it_ = (name: string, grams: number, calories: number, underOtherFood = false) => ({ name, grams, calories, underOtherFood })

  it('asks about the flagged item with the most kcal', () => {
    const q = portionQuestion([it_('Chicken curry', 250, 400), it_('Basmati rice, cooked', 180, 234, true), it_('Naan', 85, 223)])
    expect(q).toMatchObject({ item: 1, text: 'About how much of the dish is Basmati rice, cooked?' })
    expect(q?.answers.map((a) => a.label)).toEqual(['A little', 'About a third', 'About half or more', 'Not sure'])
  })

  it('does not ask about an unflagged starch', () => {
    expect(portionQuestion([it_('Chicken curry', 250, 400), it_('Basmati rice, cooked', 180, 234)])).toBeUndefined()
  })

  it('does not ask when the flagged item is under 25% of the kcal', () => {
    expect(portionQuestion([it_('Steak', 200, 500), it_('Brown rice', 60, 160, true)])).toBeUndefined()
    expect(portionQuestion([it_('Steak', 200, 500), it_('Brown rice', 80, 170, true)])?.item).toBe(1)
  })

  it('does not ask about a single-item meal', () => {
    expect(portionQuestion([it_('Fried rice', 300, 500, true)])).toBeUndefined()
  })

  it('moves the item halfway (geometrically) toward the share its answer implies', () => {
    const implied = (250 * PORTION_SHARES.third) / (1 - PORTION_SHARES.third)
    expect(applyPortionAnswer([200, 100, 50], 1, 'third')).toEqual([200, Math.round(Math.sqrt(100 * implied)), 50])
    expect(applyPortionAnswer([200, 100, 50], 1, 'third', PORTION_SHARES, 1)).toEqual([200, Math.round(implied), 50])
    expect(applyPortionAnswer([200, 100, 50], 1, 'unsure')).toEqual([200, 100, 50])
  })

  it('limits a one-step wrong answer to under 1.7x', () => {
    const steps = [['little', 'third'], ['third', 'half']] as const
    for (const [lo, hi] of steps) {
      const a = applyPortionAnswer([300, 60], 1, lo)[1]
      const b = applyPortionAnswer([300, 60], 1, hi)[1]
      expect(b / a).toBeLessThan(1.7)
    }
  })

  it('comes through on the photo result', () => {
    const m = (name: string, grams: number, kcal: number, under = false): ModelItem => ({ name, grams, kcal_per_100g: kcal, protein_per_100g: 5, carbs_per_100g: 20, fat_per_100g: 3, fiber_per_100g: 1, visibility: 'visible', under_other_food: under })
    const r = photoResultFromModel({ name: 'curry', items: [m('Chicken curry', 250, 160), m('Rice', 180, 130, true)], confidence: 'medium', notes: '' }, 1)
    expect(r.question?.item).toBe(1)
    expect(r.ingredients[1].underOtherFood).toBe(true)
  })
})

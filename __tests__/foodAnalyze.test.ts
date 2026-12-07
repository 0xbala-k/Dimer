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
  cleanQuestion,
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
      { name: 'rice', grams: 200, calories: 260, protein: 5.4, carbs: 56, fats: 0.6, fiber: 0.8, visibility: 'visible' },
      { name: 'chicken', grams: 150, calories: 248, protein: 46.5, carbs: 0, fats: 5.4, fiber: 0, visibility: 'visible' },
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

describe('follow-up question', () => {
  const q = { item: 1, text: 'Is there rice under the curry?', answers: [{ label: 'No', grams: 0 }, { label: 'Yes, a full serving', grams: 160 }], likely_answer: 1 }

  it('is part of the enforced schema, and may be null', () => {
    expect(PHOTO_SCHEMA.required).toContain('question')
    expect(PHOTO_SCHEMA.properties.question.anyOf[0]).toEqual({ type: 'null' })
  })

  it('keeps a usable question, calibrating answer weights like items', () => {
    expect(cleanQuestion(q, 2, 0.95)).toEqual({
      item: 1, text: 'Is there rice under the curry?', answers: [{ label: 'No', grams: 0 }, { label: 'Yes, a full serving', grams: 152 }], likely: 1,
    })
  })

  it.each([
    ['no question', null],
    ['an item that does not exist', { ...q, item: 2 }],
    ['a non-integer item', { ...q, item: 0.5 }],
    ['empty text', { ...q, text: '  ' }],
    ['one answer', { ...q, answers: [q.answers[0]] }],
    ['five answers', { ...q, answers: [1, 2, 3, 4, 5].map((g) => ({ label: `${g}`, grams: g })) }],
  ])('drops %s', (_label, question) => {
    expect(cleanQuestion(question as never, 2, 1)).toBeUndefined()
  })

  it('drops unusable answers and falls back to the first as likely', () => {
    const r = cleanQuestion({ ...q, answers: [...q.answers, { label: 'x', grams: -5 }, { label: '', grams: 10 }], likely_answer: 7 }, 2, 1)
    expect(r?.answers).toHaveLength(2)
    expect(r?.likely).toBe(0)
  })

  it('comes through on the photo result', () => {
    const item = { name: 'rice', grams: 100, kcal_per_100g: 130, protein_per_100g: 2.7, carbs_per_100g: 28, fat_per_100g: 0.3, fiber_per_100g: 0.4, visibility: 'visible' as const }
    const r = photoResultFromModel({ name: 'curry', items: [item, item], confidence: 'medium', notes: '', question: q }, 1)
    expect(r.question?.text).toBe('Is there rice under the curry?')
    expect(photoResultFromModel({ name: 'curry', items: [item], confidence: 'medium', notes: '', question: null }, 1).question).toBeUndefined()
  })
})

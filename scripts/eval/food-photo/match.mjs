// Matches a run's predicted items to each dish's weighed ingredients, for item-level scoring.
//
//   node scripts/eval/food-photo/match.mjs <setup> [dev|test]     — needs ANTHROPIC_API_KEY
//
// A model assigns every weighed ingredient to the predicted item that contains it, or to
// none, from NAMES ONLY (no weights, so matching can't flatter the scores). It also tags
// each predicted item with a food category. Saved to .data/matches/<setup>-<split>.json,
// keyed by dish and redone only when that dish's predicted item names change.
import fs from 'node:fs'
import { createHash } from 'node:crypto'

const dir = new URL('.', import.meta.url).pathname
const [setup, split = 'test'] = process.argv.slice(2)
const dishes = JSON.parse(fs.readFileSync(dir + 'dishes.json')).filter((d) => d.split === split)
const runs = JSON.parse(fs.readFileSync(`${dir}.data/results/${setup}-${split}.json`))
fs.mkdirSync(dir + '.data/matches', { recursive: true })
const outFile = `${dir}.data/matches/${setup}-${split}.json`
const out = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile)) : {}

export const CATEGORIES = ['meat_fish_egg', 'starch_grain', 'vegetable', 'leafy_greens', 'fruit', 'sauce_dressing_fat', 'cheese_dairy', 'mixed_dish', 'bread_baked_dessert', 'nuts_seeds', 'drink', 'other']
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['assignments', 'items'],
  properties: {
    assignments: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ingredient', 'item'],
      properties: { ingredient: { type: 'integer' }, item: { type: 'integer', description: 'predicted item number, or -1 if no predicted item contains it' } } } },
    items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['item', 'category'],
      properties: { item: { type: 'integer' }, category: { type: 'string', enum: CATEGORIES } } } },
  },
}

const itemNames = (d) => runs[d.id]?.raw?.items?.map((i) => i.name) ?? null
const key = (names) => createHash('sha1').update(JSON.stringify(names)).digest('hex').slice(0, 12)

async function match(d, names) {
  const prompt = `A food logger estimated a plate as these items:
${names.map((n, i) => `${i}. ${n}`).join('\n')}

The plate's weighed ingredients were:
${d.ingredients.map((g, i) => `${i}. ${g.name}`).join('\n')}

For every weighed ingredient, give the number of the estimated item it is part of (a sauce, oil, seasoning or garnish belongs to the item it is on or mixed into; if unclear, the main item it most likely went with). Use -1 only when no estimated item could contain it. Then give each estimated item a food category; use "mixed_dish" for an item that combines several food groups (a stew, curry, casserole, fried rice, sandwich, pizza, salad with toppings).`
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 8000, output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } }, messages: [{ role: 'user', content: prompt }] }),
  })
  const j = await r.json()
  if (!r.ok || j.stop_reason !== 'end_turn') throw new Error(`${r.status} ${j.stop_reason} ${JSON.stringify(j.error ?? '')}`)
  const m = JSON.parse(j.content.find((b) => b.type === 'text').text)
  const assign = d.ingredients.map((_, i) => {
    const a = m.assignments.find((x) => x.ingredient === i)
    return a && a.item >= 0 && a.item < names.length ? a.item : -1
  })
  const category = names.map((_, i) => m.items.find((x) => x.item === i)?.category ?? 'other')
  return { key: key(names), assign, category }
}

const todo = dishes.filter((d) => itemNames(d) && out[d.id]?.key !== key(itemNames(d)))
let next = 0
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < todo.length) {
    const d = todo[next++]
    try { out[d.id] = await match(d, itemNames(d)) } catch (e) { console.error(d.id, String(e).slice(0, 200)) }
    process.stdout.write('.')
    fs.writeFileSync(outFile, JSON.stringify(out))
  }
}))
console.log(`\n${setup}-${split}: ${dishes.filter((d) => out[d.id]).length}/${dishes.length} matched`)

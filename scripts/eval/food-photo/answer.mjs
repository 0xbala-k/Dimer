// Simulates a person answering the follow-up question for each dish of a run.
//
//   node scripts/eval/food-photo/answer.mjs <setup> [dev|test]        — needs ANTHROPIC_API_KEY
//
// For every dish whose result asks a question, a model plays the person who served the
// meal: it sees the question, the offered answers and the weighed ingredients, and picks
// the true answer. The run is copied to <setup>.answered-<split>.json with that item's
// grams set to the chosen answer's grams (before calibration, like the rest of the raw
// output), so score.mjs / analyze.mjs / compare.mjs can score it like any other run.
// A real person answers less precisely than this, so treat the result as an upper bound.
import fs from 'node:fs'

const dir = new URL('.', import.meta.url).pathname
const [setup, split = 'test'] = process.argv.slice(2)
const dishes = JSON.parse(fs.readFileSync(dir + 'dishes.json')).filter((d) => d.split === split)
const runs = JSON.parse(fs.readFileSync(`${dir}.data/results/${setup}-${split}.json`))
fs.mkdirSync(dir + '.data/answers', { recursive: true })
const cacheFile = `${dir}.data/answers/${setup}-${split}.json`
const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile)) : {}

const SCHEMA = { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'integer' } } }

async function pick(d, q, itemName) {
  const prompt = `You served this meal and know exactly what is on the plate:
${d.ingredients.map((g) => `- ${g.name}: ${g.grams} g`).join('\n')}

A food-logging app asks about the item "${itemName}": ${q.text}
Answers:
${q.answers.map((a, i) => `${i}. ${a.label}`).join('\n')}

Pick the answer that is true for this plate, as the person who served it would. Judge from what is on the plate, not from any gram figures. Reply with the answer's number.`
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 4000, output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } }, messages: [{ role: 'user', content: prompt }] }),
  })
  const j = await r.json()
  if (!r.ok || j.stop_reason !== 'end_turn') throw new Error(`${r.status} ${j.stop_reason} ${JSON.stringify(j.error ?? '')}`)
  const a = JSON.parse(j.content.find((b) => b.type === 'text').text).answer
  return Number.isInteger(a) && a >= 0 && a < q.answers.length ? a : q.likely_answer ?? 0
}

const asked = dishes.filter((d) => {
  const q = runs[d.id]?.raw?.question
  return q && Number.isInteger(q.item) && q.item < runs[d.id].raw.items.length && q.answers?.length >= 2
})
let next = 0
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < asked.length) {
    const d = asked[next++]
    if (cache[d.id] != null) continue
    const raw = runs[d.id].raw
    try { cache[d.id] = await pick(d, raw.question, raw.items[raw.question.item].name) } catch (e) { console.error(d.id, String(e).slice(0, 200)) }
    fs.writeFileSync(cacheFile, JSON.stringify(cache))
  }
}))

const out = {}
for (const [id, r] of Object.entries(runs)) {
  if (!r.raw || cache[id] == null || !r.raw.question) { out[id] = r; continue }
  const q = r.raw.question
  const items = r.raw.items.map((it, i) => (i === q.item ? { ...it, grams: q.answers[cache[id]].grams } : it))
  out[id] = { ...r, raw: { ...r.raw, items }, answered: cache[id] }
}
fs.writeFileSync(`${dir}.data/results/${setup}.answered-${split}.json`, JSON.stringify(out, null, 1))
console.log(`${setup}-${split}: question asked for ${asked.length}/${dishes.length} dishes, answered ${asked.filter((d) => cache[d.id] != null).length}`)

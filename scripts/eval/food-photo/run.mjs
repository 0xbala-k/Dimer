// Runs one setup over a split of dishes.json and saves each answer to .data/results/<setup>-<split>.json.
//
//   node scripts/eval/food-photo/run.mjs <setup> [dev|test]
//
// Setups:
//   named    this branch's prompt and model (logic.ts), with the dish name  — needs ANTHROPIC_API_KEY
//   unnamed  the same, photo only                                          — needs ANTHROPIC_API_KEY
//   live     the deployed food-analyze function, photo only                — needs SUPABASE_URL, SUPABASE_ANON_KEY
//
// A suffix after a dot names a separate run of the same setup, e.g. "named.r2" for a
// repeat, or "named.fable" together with EVAL_MODEL / EVAL_EFFORT to try another model
// or effort without changing logic.ts (EVAL_MODEL=claude-fable-5-2 EVAL_EFFORT=high), or
// EVAL_SYSTEM_FILE=path to try a different system prompt. EVAL_SIDE=1 also sends the dish's
// side-angle frame (.data/side/<id>.jpg, from fetch-side.sh) as a second photo of the meal.
//
// For named/unnamed the raw model output is saved, so score.mjs can apply any
// PORTION_CALIBRATION without calling the model again. Re-running resumes.
import fs from 'node:fs'
import { buildPhotoRequest } from '../../../supabase/functions/food-analyze/logic.ts'

const dir = new URL('.', import.meta.url).pathname
const [setup, split = 'test'] = process.argv.slice(2)
const base = setup.split('.')[0]
if (!['named', 'unnamed', 'live'].includes(base)) throw new Error('setup must be named, unnamed or live (optionally with a .suffix)')
const dishes = JSON.parse(fs.readFileSync(dir + 'dishes.json')).filter((d) => d.split === split)
fs.mkdirSync(dir + '.data/results', { recursive: true })
const outFile = `${dir}.data/results/${setup}-${split}.json`
const results = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile)) : {}

async function viaClaude(img, dish) {
  const side = `${dir}.data/side/${dish.id}.jpg`
  const images = process.env.EVAL_SIDE && fs.existsSync(side) ? [img, fs.readFileSync(side).toString('base64')] : [img]
  const body = buildPhotoRequest(images, base === 'named' ? { dishName: dish.name } : {})
  if (process.env.EVAL_MODEL) body.model = process.env.EVAL_MODEL
  if (process.env.EVAL_EFFORT) body.output_config = { ...body.output_config, effort: process.env.EVAL_EFFORT }
  if (process.env.EVAL_SYSTEM_FILE) body.system = fs.readFileSync(process.env.EVAL_SYSTEM_FILE, 'utf8')
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body),
  })
  const j = await r.json()
  if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(j).slice(0, 300)}`)
  if (j.stop_reason !== 'end_turn') throw new Error(`stop_reason ${j.stop_reason}`)
  return { raw: JSON.parse(j.content.find((b) => b.type === 'text').text), usage: j.usage }
}

async function viaLive(img) {
  const key = process.env.SUPABASE_ANON_KEY
  const r = await fetch(`${process.env.SUPABASE_URL}/functions/v1/food-analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, apikey: key },
    body: JSON.stringify({ mode: 'photo', data: img }),
  })
  const j = await r.json()
  if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(j)}`)
  return { result: j }
}

const todo = dishes.filter((d) => !results[d.id] || results[d.id].error)
let next = 0
async function worker() {
  while (next < todo.length) {
    const d = todo[next++]
    const img = fs.readFileSync(`${dir}.data/img/${d.id}.jpg`).toString('base64')
    const t0 = Date.now()
    try {
      results[d.id] = { ...(base === 'live' ? await viaLive(img) : await viaClaude(img, d)), ms: Date.now() - t0 }
    } catch (e) {
      results[d.id] = { error: String(e).slice(0, 300) }
    }
    process.stdout.write(results[d.id].error ? 'x' : '.')
    fs.writeFileSync(outFile, JSON.stringify(results, null, 1))
  }
}
await Promise.all(Array.from({ length: 4 }, worker))
console.log(`\n${setup}-${split}: ${Object.values(results).filter((r) => !r.error).length}/${dishes.length} ok`)

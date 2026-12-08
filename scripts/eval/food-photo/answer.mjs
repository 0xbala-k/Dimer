// Simulates answering the portion question and reports its effect, paired on one run.
//
//   node scripts/eval/food-photo/answer.mjs <setup> [dev|test]          # report (needs match.mjs for the run)
//   node scripts/eval/food-photo/answer.mjs <setup> dev fit             # median true share per answer → PORTION_SHARES
//
// The question comes from logic.ts (portionQuestion): at most one per dish, about the
// flagged item with the most kcal. Answerers pick from the weighed truth:
//   exact  the answer whose share band holds the item's true share of the dish's weight
//          (cut-offs halfway between neighbouring PORTION_SHARES)
//   rough  the same, but for a fixed 1 in 3 dishes (by a hash of the dish id) a neighbouring answer
// "Not sure" is never picked here. Answered runs are written as <setup>.ans-exact / .ans-rough
// so score.mjs / analyze.mjs / compare.mjs can score them too.
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { photoResultFromModel, applyPortionAnswer, PORTION_SHARES, PORTION_ORDER, PORTION_CALIBRATION } from '../../../supabase/functions/food-analyze/logic.ts'

const dir = new URL('.', import.meta.url).pathname
const [setup, split = 'test', mode = 'report'] = process.argv.slice(2)
const calibration = setup.split('.')[0] === 'unnamed' ? PORTION_CALIBRATION.photoOnly : PORTION_CALIBRATION.withDishName
const dishes = JSON.parse(fs.readFileSync(dir + 'dishes.json')).filter((d) => d.split === split)
const runs = JSON.parse(fs.readFileSync(`${dir}.data/results/${setup}-${split}.json`))
const matches = JSON.parse(fs.readFileSync(`${dir}.data/matches/${setup}-${split}.json`))
const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length
const median = (x) => { const s = [...x].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const ape = (p, t) => Math.abs(p - t) / t

// Cut-offs between answers: halfway between the v3 starting shares (0.15 / 0.30 / 0.50), frozen
// so that refitting PORTION_SHARES never moves the simulated answerer's bands.
const START_SHARES = { little: 0.15, third: 0.3, half: 0.5 }
const CUTS = PORTION_ORDER.slice(1).map((k, i) => (START_SHARES[PORTION_ORDER[i]] + START_SHARES[k]) / 2)
const exactAnswer = (share) => PORTION_ORDER[CUTS.filter((c) => share >= c).length]
function roughAnswer(id, exact) {
  const h = createHash('sha1').update(id).digest()
  if (h[0] % 3 !== 0) return exact
  const i = PORTION_ORDER.indexOf(exact)
  if (i === 0) return PORTION_ORDER[1]
  if (i === PORTION_ORDER.length - 1) return PORTION_ORDER[i - 1]
  return PORTION_ORDER[h[1] % 2 ? i - 1 : i + 1]
}

// Every dish with its question (if any) and the asked item's true weight.
const rows = []
for (const d of dishes) {
  const r = runs[d.id]
  if (!r?.raw || !matches[d.id]) continue
  const p0 = photoResultFromModel(r.raw, calibration)
  const q = p0.question
  let trueItem = null
  if (q) trueItem = d.ingredients.filter((_, k) => matches[d.id].assign[k] === q.item).reduce((a, g) => a + g.grams, 0)
  rows.push({ d, raw: r.raw, p0, q, trueItem, share: q ? trueItem / d.grams : null })
}
const asked = rows.filter((x) => x.q)

if (mode === 'fit') {
  console.log(`cut-offs ${CUTS.map((c) => c.toFixed(3)).join(' / ')}`)
  for (const a of PORTION_ORDER) {
    const s = asked.filter((x) => exactAnswer(x.share) === a).map((x) => x.share)
    console.log(`${a.padEnd(7)} n=${String(s.length).padStart(2)}  median true share ${s.length ? median(s).toFixed(3) : '–'}   (current ${PORTION_SHARES[a]})`)
  }
  process.exit(0)
}

function answered(x, answer, shares) {
  const grams = applyPortionAnswer(x.raw.items.map((i) => i.grams), x.q.item, answer, shares)
  const raw = { ...x.raw, items: x.raw.items.map((it, i) => ({ ...it, grams: grams[i] })) }
  return { raw, p: photoResultFromModel(raw, calibration) }
}
// Leave-one-out shares: fitted on every other asked dish, so a dish never scores with its own truth.
function looShares(x) {
  const out = {}
  for (const a of PORTION_ORDER) {
    const s = asked.filter((y) => y !== x && exactAnswer(y.share) === a).map((y) => y.share)
    out[a] = s.length ? median(s) : PORTION_SHARES[a]
  }
  return out
}

const variants = {
  'no answer': (x) => ({ raw: x.raw, p: x.p0 }),
  exact: (x) => answered(x, exactAnswer(x.share), PORTION_SHARES),
  rough: (x) => answered(x, roughAnswer(x.d.id, exactAnswer(x.share)), PORTION_SHARES),
  'exact, leave-one-out': (x) => answered(x, exactAnswer(x.share), looShares(x)),
  'rough, leave-one-out': (x) => answered(x, roughAnswer(x.d.id, exactAnswer(x.share)), looShares(x)),
}

const pct = (v) => `${(v * 100).toFixed(process.env.DECIMALS ? 2 : 0)}%`
console.log(`${setup} · ${split} · ${rows.length} dishes · question asked on ${asked.length} (${pct(asked.length / rows.length)}) · shares ${JSON.stringify(PORTION_SHARES)}`)
const itemRows = asked.filter((x) => x.trueItem > 0)
console.log(`asked item has a weighed match on ${itemRows.length}/${asked.length} asked dishes\n`)
console.log('answers'.padEnd(22) + 'asked-item g err'.padStart(18) + 'asked dish g err'.padStart(18) + 'asked dish kcal err'.padStart(21) + 'all-dish g err'.padStart(16))
for (const [name, fn] of Object.entries(variants)) {
  const out = new Map(rows.map((x) => [x, x.q ? fn(x) : { raw: x.raw, p: x.p0 }]))
  const itemErr = mean(itemRows.map((x) => ape(out.get(x).p.ingredients[x.q.item].grams, x.trueItem)))
  const askedG = mean(asked.map((x) => ape(out.get(x).p.grams, x.d.grams)))
  const askedK = mean(asked.map((x) => ape(out.get(x).p.calories, x.d.calories)))
  const allG = mean(rows.map((x) => ape(out.get(x).p.grams, x.d.grams)))
  console.log(name.padEnd(22) + pct(itemErr).padStart(18) + pct(askedG).padStart(18) + pct(askedK).padStart(21) + pct(allG).padStart(16))
  if (name === 'exact' || name === 'rough') {
    const file = {}
    for (const [id, r] of Object.entries(runs)) {
      const x = rows.find((y) => y.d.id === id)
      file[id] = x && x.q ? { ...r, raw: out.get(x).raw } : r
    }
    fs.writeFileSync(`${dir}.data/results/${setup}.ans-${name}-${split}.json`, JSON.stringify(file))
  }
}
const dist = {}
asked.forEach((x) => { const a = exactAnswer(x.share); dist[a] = (dist[a] ?? 0) + 1 })
console.log(`\nexact answers: ${JSON.stringify(dist)}`)

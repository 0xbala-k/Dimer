// Scores saved runs against the weighed truth.
//
//   node scripts/eval/food-photo/score.mjs <split> <setup>[@calibration] ...
//   node scripts/eval/food-photo/score.mjs fit <setup>     # fit PORTION_CALIBRATION on the dev split
//
// "@calibration" re-applies a grams multiplier to saved raw output (default:
// PORTION_CALIBRATION in logic.ts: withDishName for "named", photoOnly otherwise). "live" results are scored as returned.
import fs from 'node:fs'
import { photoResultFromModel, PORTION_CALIBRATION } from '../../../supabase/functions/food-analyze/logic.ts'

const dir = new URL('.', import.meta.url).pathname
const all = JSON.parse(fs.readFileSync(dir + 'dishes.json'))
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length
const load = (setup, split) => JSON.parse(fs.readFileSync(`${dir}.data/results/${setup}-${split}.json`))

function predictions(setup, split, calibration) {
  const res = load(setup, split)
  return all.filter((d) => d.split === split).map((d) => {
    const r = res[d.id]
    if (!r || r.error) return { d, p: null }
    return { d, p: r.result ?? photoResultFromModel(r.raw, calibration) }
  })
}

const [first, ...rest] = process.argv.slice(2)
if (first === 'fit') {
  const setup = rest[0]
  const rows = predictions(setup, 'dev', 1).filter((x) => x.p && x.p.grams > 0)
  const ratio = median(rows.map(({ d, p }) => d.grams / p.grams))
  console.log(`${setup} on dev (${rows.length} dishes): median true/estimated grams = ${ratio.toFixed(3)} → PORTION_CALIBRATION ≈ ${ratio.toFixed(2)}`)
  process.exit(0)
}

const split = first
const pct = (x) => `${(x * 100).toFixed(0)}%`
console.log(`split: ${split}\n`)
console.log('setup'.padEnd(20) + 'n'.padStart(4) + 'kcal err'.padStart(10) + 'kcal ≤20%'.padStart(11) + 'kcal bias'.padStart(11) + 'grams err'.padStart(11) + 'grams bias'.padStart(12) + 'grams ≤25%'.padStart(12) + 'P/C/F err g'.padStart(15) + 'top value'.padStart(12) + 'fail'.padStart(6))
for (const arg of rest) {
  const [setup, cal] = arg.split('@')
  const defaultCal = setup.split('.')[0] === 'named' ? PORTION_CALIBRATION.withDishName : PORTION_CALIBRATION.photoOnly
  const rows = predictions(setup, split, cal ? Number(cal) : defaultCal)
  const ok = rows.filter((x) => x.p)
  const kErr = ok.map(({ d, p }) => (p.calories - d.calories) / d.calories)
  const withGrams = ok.filter(({ p }) => p.grams > 0)
  const gErr = withGrams.map(({ d, p }) => (p.grams - d.grams) / d.grams)
  const macro = ['protein', 'carbs', ['fats', 'fat']].map((k) => { const [pk, dk] = Array.isArray(k) ? k : [k, k]; return mean(ok.map(({ d, p }) => Math.abs(p[pk] - d[dk]))).toFixed(0) }).join('/')
  const counts = {}; ok.forEach(({ p }) => { counts[p.calories] = (counts[p.calories] ?? 0) + 1 })
  const [topV, topN] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]
  console.log(
    arg.padEnd(20) + String(ok.length).padStart(4) +
    pct(mean(kErr.map(Math.abs))).padStart(10) + pct(mean(kErr.map((e) => Math.abs(e) <= 0.2 ? 1 : 0))).padStart(11) + ('+' + pct(median(kErr))).replace('+-', '-').padStart(11) +
    (gErr.length ? pct(mean(gErr.map(Math.abs))) : '–').padStart(11) + (gErr.length ? ('+' + pct(median(gErr))).replace('+-', '-') : '–').padStart(12) + (gErr.length ? pct(mean(gErr.map((e) => Math.abs(e) <= 0.25 ? 1 : 0))) : '–').padStart(12) +
    macro.padStart(15) + `${topV}×${topN}`.padStart(12) + String(rows.length - ok.length).padStart(6),
  )
}

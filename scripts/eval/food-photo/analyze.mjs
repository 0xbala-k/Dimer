// Absolute-error report for one run: dish- and item-level weight and calorie error,
// where the calorie error comes from (grams vs kcal per gram), worst items and patterns.
//
//   node scripts/eval/food-photo/analyze.mjs <setup> [dev|test] [calibration] [--json]
//
// Item level needs match.mjs to have been run for the same setup and split.
// "Within 10%" etc. are shares of dishes (dish level) or of matched items (item level).
import fs from 'node:fs'
import { photoResultFromModel, PORTION_CALIBRATION } from '../../../supabase/functions/food-analyze/logic.ts'

const dir = new URL('.', import.meta.url).pathname
const args = process.argv.slice(2)
const asJson = args.includes('--json')
const [setup, split = 'test', cal] = args.filter((a) => a !== '--json')
const calibration = cal ? Number(cal) : setup.split('.')[0] === 'unnamed' ? PORTION_CALIBRATION.photoOnly : PORTION_CALIBRATION.withDishName
const dishes = JSON.parse(fs.readFileSync(dir + 'dishes.json')).filter((d) => d.split === split)
const runs = JSON.parse(fs.readFileSync(`${dir}.data/results/${setup}-${split}.json`))
const matchFile = `${dir}.data/matches/${setup}-${split}.json`
const matches = fs.existsSync(matchFile) ? JSON.parse(fs.readFileSync(matchFile)) : {}

const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length
const median = (x) => { const s = [...x].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const ape = (p, t) => Math.abs(p - t) / t
const stats = (errs) => ({ n: errs.length, mean: mean(errs), median: median(errs), within10: mean(errs.map((e) => (e <= 0.1 ? 1 : 0))), within20: mean(errs.map((e) => (e <= 0.2 ? 1 : 0))) })

// ── dish level ─────────────────────────────────────────────────────────────
const dishRows = []
const itemRows = []
let missedKcal = 0, totalKcal = 0, phantomKcal = 0, predKcal = 0
for (const d of dishes) {
  const r = runs[d.id]
  if (!r?.raw) continue
  const p = photoResultFromModel(r.raw, calibration)
  dishRows.push({ d, p })
  const m = matches[d.id]
  if (!m) continue
  totalKcal += d.calories
  predKcal += p.calories
  d.ingredients.forEach((g, k) => { if (m.assign[k] === -1) missedKcal += g.calories })
  p.ingredients.forEach((it, i) => {
    const parts = d.ingredients.filter((_, k) => m.assign[k] === i)
    const tg = parts.reduce((a, g) => a + g.grams, 0)
    const tk = parts.reduce((a, g) => a + g.calories, 0)
    if (tg <= 0) { phantomKcal += it.calories; return }
    itemRows.push({ dish: d.id, dishName: d.name, name: it.name, category: m.category[i], visibility: it.visibility, pg: it.grams, tg, pk: it.calories, tk, parts: parts.map((g) => g.name) })
  })
}

const dishG = stats(dishRows.map(({ d, p }) => ape(p.grams, d.grams)))
const dishK = stats(dishRows.map(({ d, p }) => ape(p.calories, d.calories)))
const itemG = stats(itemRows.map((x) => ape(x.pg, x.tg)))
const itemsWithKcal = itemRows.filter((x) => x.tk > 0)
const itemK = stats(itemsWithKcal.map((x) => ape(x.pk, x.tk)))
// Errors weighted by size: total absolute error as a share of the total (small items count less).
const wG = itemRows.reduce((a, x) => a + Math.abs(x.pg - x.tg), 0) / itemRows.reduce((a, x) => a + x.tg, 0)
const wK = itemsWithKcal.reduce((a, x) => a + Math.abs(x.pk - x.tk), 0) / itemsWithKcal.reduce((a, x) => a + x.tk, 0)

// ── where calorie error comes from ─────────────────────────────────────────
// Counterfactuals: calories with the true weight but the model's kcal/g, and with the
// model's weight but the true kcal/g. log(kcal ratio) = log(grams ratio) + log(kcal/g ratio).
function decompose(rows) {
  const lg = rows.map((x) => Math.log(x.pg / x.tg))
  const ld = rows.map((x) => Math.log((x.pk / x.pg) / (x.tk / x.tg)))
  const lk = rows.map((_, i) => lg[i] + ld[i])
  const v = (a) => mean(a.map((x) => x * x))
  const cross = 2 * mean(lg.map((x, i) => x * ld[i]))
  return {
    kcalErr: mean(rows.map((x) => ape(x.pk, x.tk))),
    ifGramsRight: mean(rows.map((x) => ape((x.pk / x.pg) * x.tg, x.tk))),
    ifDensityRight: mean(rows.map((x) => ape((x.tk / x.tg) * x.pg, x.tk))),
    shareGrams: v(lg) / v(lk), shareDensity: v(ld) / v(lk), shareCross: cross / v(lk),
  }
}
const decDish = decompose(dishRows.filter(({ p }) => p.grams > 0).map(({ d, p }) => ({ pg: p.grams, tg: d.grams, pk: p.calories, tk: d.calories })))
const decItem = decompose(itemsWithKcal.filter((x) => x.pg > 0 && x.pk > 0))

// ── patterns ───────────────────────────────────────────────────────────────
function groupBy(rows, keyFn) {
  const g = {}
  rows.forEach((x) => { (g[keyFn(x)] ??= []).push(x) })
  return Object.entries(g).map(([k, xs]) => ({
    group: k, n: xs.length,
    gramsMedianErr: median(xs.map((x) => ape(x.pg, x.tg))),
    gramsBias: median(xs.map((x) => x.pg / x.tg - 1)),
    within20: mean(xs.map((x) => (ape(x.pg, x.tg) <= 0.2 ? 1 : 0))),
    kcalShare: xs.reduce((a, x) => a + x.tk, 0),
  })).sort((a, b) => b.n - a.n)
}
const totalItemKcal = itemRows.reduce((a, x) => a + x.tk, 0)
const byCategory = groupBy(itemRows, (x) => x.category)
const bySize = groupBy(itemRows, (x) => (x.tg < 30 ? 'a <30 g' : x.tg < 100 ? 'b 30-99 g' : x.tg < 200 ? 'c 100-199 g' : 'd 200+ g')).sort((a, b) => a.group.localeCompare(b.group))
const byParts = groupBy(itemRows, (x) => (x.parts.length >= 4 ? 'covers 4+ ingredients' : x.parts.length >= 2 ? 'covers 2-3 ingredients' : 'single ingredient'))
const dishBySize = (() => {
  const g = {}
  dishRows.forEach(({ d, p }) => { const k = d.grams < 200 ? 'a <200 g' : d.grams < 400 ? 'b 200-399 g' : 'c 400+ g'; (g[k] ??= []).push({ e: ape(p.grams, d.grams), b: p.grams / d.grams - 1 }) })
  return Object.entries(g).sort().map(([k, xs]) => ({ group: k, n: xs.length, gramsMedianErr: median(xs.map((x) => x.e)), gramsBias: median(xs.map((x) => x.b)) }))
})()
const worst = itemRows.filter((x) => x.tg >= 20).map((x) => ({ ...x, logErr: Math.abs(Math.log(Math.max(x.pg, 1) / x.tg)) })).sort((a, b) => b.logErr - a.logErr).slice(0, 15)

const report = { setup, split, calibration, dish: { grams: dishG, kcal: dishK }, item: { grams: itemG, kcal: itemK, weightedGramsErr: wG, weightedKcalErr: wK }, coverage: { missedKcalShare: missedKcal / totalKcal, phantomKcalShare: phantomKcal / predKcal, matchedItems: itemRows.length }, decDish, decItem, byCategory, bySize, byParts, dishBySize, worst }
if (asJson) { console.log(JSON.stringify(report)); process.exit(0) }

const pct = (x) => `${(x * 100).toFixed(0)}%`
const sgn = (x) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`
const line = (label, s) => console.log(`${label.padEnd(26)}${String(s.n).padStart(5)}${pct(s.mean).padStart(9)}${pct(s.median).padStart(9)}${pct(s.within10).padStart(9)}${pct(s.within20).padStart(9)}`)
console.log(`${setup} · ${split} · grams × ${calibration}\n`)
console.log(`${''.padEnd(26)}${'n'.padStart(5)}${'mean'.padStart(9)}${'median'.padStart(9)}${'≤10%'.padStart(9)}${'≤20%'.padStart(9)}   (absolute % error)`)
line('weight, per dish', dishG); line('weight, per item', itemG); line('calories, per dish', dishK); line('calories, per item', itemK)
console.log(`\nsize-weighted item error (total |error| ÷ total): weight ${pct(wG)}, calories ${pct(wK)}`)
console.log(`coverage: weighed ingredients matched to no item = ${pct(missedKcal / totalKcal)} of true kcal; predicted items with no weighed match = ${pct(phantomKcal / predKcal)} of predicted kcal`)
for (const [label, dec] of [['per dish', decDish], ['per item', decItem]]) {
  console.log(`\ncalorie error ${label}: ${pct(dec.kcalErr)} mean abs. With the true weight it would be ${pct(dec.ifGramsRight)}; with the true kcal/g, ${pct(dec.ifDensityRight)}.`)
  console.log(`  squared log error: ${pct(dec.shareGrams)} grams, ${pct(dec.shareDensity)} kcal/g, ${pct(dec.shareCross)} interaction`)
}
const table = (title, rows) => {
  console.log(`\n${title}\n${'group'.padEnd(26)}${'n'.padStart(5)}${'med err'.padStart(9)}${'bias'.padStart(8)}${'≤20%'.padStart(7)}${'kcal share'.padStart(12)}`)
  rows.forEach((r) => console.log(`${r.group.padEnd(26)}${String(r.n).padStart(5)}${pct(r.gramsMedianErr).padStart(9)}${sgn(r.gramsBias).padStart(8)}${pct(r.within20).padStart(7)}${pct(r.kcalShare / totalItemKcal).padStart(12)}`))
}
table('item weight error by food category', byCategory)
table('item weight error by true item size', bySize)
table('item weight error by how many weighed ingredients the item covers', byParts)
console.log(`\ndish weight error by true dish size\n${'group'.padEnd(26)}${'n'.padStart(5)}${'med err'.padStart(9)}${'bias'.padStart(8)}`)
dishBySize.forEach((r) => console.log(`${r.group.padEnd(26)}${String(r.n).padStart(5)}${pct(r.gramsMedianErr).padStart(9)}${sgn(r.gramsBias).padStart(8)}`))
console.log('\nworst items (true weight ≥ 20 g), by |log(est/true)|')
worst.forEach((x) => console.log(`  ${String(x.pg).padStart(4)} g vs ${String(Math.round(x.tg)).padStart(4)} g  ${String(x.pk).padStart(4)} vs ${String(Math.round(x.tk)).padStart(4)} kcal  [${x.category}] ${x.name}  ← ${x.parts.slice(0, 5).join(', ')}${x.parts.length > 5 ? '…' : ''}  (${x.dishName})`))

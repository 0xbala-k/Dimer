// One-line absolute-error summary per run, for comparing setups on the same split.
//
//   node scripts/eval/food-photo/compare.mjs <split> <setup>[@calibration] ...
//
// Dish-level columns need only run.mjs; item-level columns also need match.mjs.
import { execFileSync } from 'node:child_process'

const dir = new URL('.', import.meta.url).pathname
const [split, ...setups] = process.argv.slice(2)
const pct = (x) => (x == null || Number.isNaN(x) ? '–' : `${(x * 100).toFixed(0)}%`)
const cols = ['dish g mean', 'dish g med', 'dish g ≤10%', 'dish g ≤20%', 'item g mean', 'item g med', 'item g ≤20%', 'dish kcal mean', 'dish kcal med', 'dish kcal ≤20%']
console.log(`split: ${split}  (absolute % error)\n` + 'setup'.padEnd(22) + cols.map((c) => c.padStart(15)).join(''))
for (const arg of setups) {
  const [setup, cal] = arg.split('@')
  const out = execFileSync('node', [dir + 'analyze.mjs', setup, split, ...(cal ? [cal] : []), '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const r = JSON.parse(out)
  const it = r.item.grams.n ? r.item.grams : { mean: null, median: null, within20: null }
  const v = [r.dish.grams.mean, r.dish.grams.median, r.dish.grams.within10, r.dish.grams.within20, it.mean, it.median, it.within20, r.dish.kcal.mean, r.dish.kcal.median, r.dish.kcal.within20]
  console.log(arg.padEnd(22) + v.map((x) => pct(x).padStart(15)).join(''))
}

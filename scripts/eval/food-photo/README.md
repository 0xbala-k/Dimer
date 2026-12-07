# Food photo accuracy eval

Measures how close photo analysis gets to weighed truth, using plates from
Google's public [Nutrition5k](https://github.com/google-research-datasets/Nutrition5k)
dataset: overhead photos of cafeteria plates where every ingredient was weighed.

`dishes.json` holds 139 dishes with their true calories, weight and macros:

- **dev** (60, from Nutrition5k's train split): for tuning the prompt and fitting `PORTION_CALIBRATION`.
- **test** (79, from its test split): only for reporting. Don't tune on it.

Each dish also has a short `name` like a user would type ("cottage cheese and
berries"), written by a model from the dish's main ingredients, without amounts.

## Run

```sh
scripts/eval/food-photo/fetch.sh                      # download photos (macOS sips or ImageMagick)
export ANTHROPIC_API_KEY=...                          # for named / unnamed
node scripts/eval/food-photo/run.mjs named test       # this branch's logic.ts, with the dish name
node scripts/eval/food-photo/run.mjs unnamed test     # same, photo only
SUPABASE_URL=... SUPABASE_ANON_KEY=... node scripts/eval/food-photo/run.mjs live test   # deployed function
node scripts/eval/food-photo/score.mjs test live named unnamed
```

A test-split run is 79 calls, about $1.50 on Sonnet 5.5. Runs resume where they
left off. `named`/`unnamed` save the model's raw per-item answers, so changing
`PORTION_CALIBRATION` or the result code only needs `score.mjs`, not new calls.

## Absolute error, side photos and follow-up questions

```sh
node scripts/eval/food-photo/match.mjs named test        # match predicted items to weighed ingredients (by name)
node scripts/eval/food-photo/analyze.mjs named test      # dish/item absolute error, grams vs kcal/g, patterns, worst items
node scripts/eval/food-photo/compare.mjs dev named named.r2 named.side   # one summary line per run

FFMPEG=/path/to/ffmpeg scripts/eval/food-photo/fetch-side.sh   # one side-angle frame per dish
EVAL_SIDE=1 node scripts/eval/food-photo/run.mjs named.side dev  # overhead + side photo

node scripts/eval/food-photo/answer.mjs named dev        # simulate answering the follow-up question → named.answered
```

Runs of the same setup differ by about ±4 points on dev, so smaller differences are noise.
Run names can carry a suffix (`named.r2`, `named.fable`); `EVAL_MODEL`, `EVAL_EFFORT` and
`EVAL_SYSTEM_FILE` try another model, effort or system prompt without editing logic.ts.

## Re-fitting the portion calibration

After changing the prompt or model, re-run `named` and `unnamed` on **dev**, then:

```sh
node scripts/eval/food-photo/score.mjs fit named      # → PORTION_CALIBRATION.withDishName
node scripts/eval/food-photo/score.mjs fit unnamed    # → PORTION_CALIBRATION.photoOnly
```

Each prints the median true/estimated weight ratio. Set it in
`supabase/functions/food-analyze/logic.ts`, then check the test split once.

## Caveats

- These are 640×480 overhead cafeteria plates, mostly small portions (median 282 g).
  Real phone photos of home and restaurant meals will score differently; the
  numbers are for comparing versions, not a promise about any one meal.
- Truth calories come from Nutrition5k's per-ingredient USDA lookups, so "truth" has its own error.
- Dish names were generated from the true ingredient list, so the named runs may
  be slightly better informed than a real user's name would make them.

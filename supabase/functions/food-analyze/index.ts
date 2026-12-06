// supabase/functions/food-analyze/index.ts
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { parseAnalyzeInput, buildPhotoRequest, photoResultFromModel, portionCalibration } from './logic.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// Text entry only; photos use PHOTO_SYSTEM in logic.ts.
const SYSTEM = `You are a nutrition analysis assistant. Return ONLY valid JSON, no markdown.

Schema:
{
  "name": "short dish name",
  "calories": <kcal number>,
  "protein": <grams number>,
  "carbs": <grams number>,
  "fats": <grams number>,
  "fiber": <grams number>,
  "ingredients": [{ "name": "string", "calories": 0, "protein": 0, "carbs": 0, "fats": 0, "fiber": 0 }],
  "confidence": "high" | "medium" | "low",
  "notes": "any caveats"
}

Rules:
- All macros in grams. Calories in kcal. Fiber in grams (0 if unknown).
- If weight stated (e.g. "150g chicken"), use that weight.
- If no weight, use a typical single serving.
- If unrecognizable, return { "error": "unrecognized" }.
- Never refuse. Always estimate. Mark confidence low if uncertain.`

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const input = parseAnalyzeInput(await req.json())
    if (!input.ok) {
      return new Response(JSON.stringify({ error: 'invalid_input' }), {
        status: 400,
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const anthropicKey = Deno.env.get('ANTHROPIC_API_KEY') ?? ''

    if (input.mode === 'photo') {
      // dishName and description are user text: buildPhotoRequest keeps them
      // inside the user turn, never the system prompt.
      const photoRes = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': anthropicKey,
          'anthropic-version': '2023-06-01',
          // If a safety classifier declines, the API retries on a fallback model.
          'anthropic-beta': 'server-side-fallback-2026-07-01',
        },
        body: JSON.stringify({
          ...buildPhotoRequest(input.images, { dishName: input.dishName, description: input.description }),
          fallbacks: 'default',
        }),
      })
      const photoJson = await photoRes.json()
      if (!photoRes.ok || photoJson.stop_reason !== 'end_turn') {
        console.error('[food-analyze] photo request failed', photoRes.status, photoJson.stop_reason, JSON.stringify(photoJson.error ?? {}))
        return json({ error: 'analysis_failed' }, 502)
      }
      const text = (photoJson.content ?? []).find((b: { type: string }) => b.type === 'text')?.text ?? ''
      const result = photoResultFromModel(JSON.parse(text), portionCalibration(input.dishName))
      if (result.ingredients.length === 0) return json({ error: 'unrecognized' }, 422)
      return json(result)
    }

    const messages = [{ role: 'user', content: `Analyze this food and return JSON: ${input.text}` }]
    const maxTokens = 512

    const claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': anthropicKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: maxTokens,
        system: SYSTEM,
        messages,
      }),
    })
    const claudeJson = await claudeRes.json()
    const text = claudeJson.content?.[0]?.text ?? ''

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(text)
    } catch {
      // retry with prefilled assistant turn to force JSON output
      const retry = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20251001',
          max_tokens: maxTokens,
          system: SYSTEM,
          messages: [...messages, { role: 'assistant', content: '{' }],
        }),
      })
      const retryJson = await retry.json()
      try {
        parsed = JSON.parse('{' + (retryJson.content?.[0]?.text ?? ''))
      } catch {
        return new Response(JSON.stringify({ error: 'parse_failed' }), {
          status: 422,
          headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
    }

    if (parsed.error) {
      return new Response(JSON.stringify({ error: parsed.error }), {
        status: 422,
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    return new Response(JSON.stringify({
      name: parsed.name ?? 'Unknown',
      calories: Number(parsed.calories ?? 0),
      protein: Number(parsed.protein ?? 0),
      carbs: Number(parsed.carbs ?? 0),
      fats: Number(parsed.fats ?? 0),
      fiber: Number(parsed.fiber ?? 0),
      ingredients: (parsed.ingredients as unknown[]) ?? [],
      source: 'claude',
      confidence: parsed.confidence ?? 'low',
      notes: parsed.notes,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })

  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})

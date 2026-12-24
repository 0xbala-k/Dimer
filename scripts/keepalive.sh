#!/bin/bash
# Writes the keepalive row, then reads it back to prove the write landed.
# Exits non-zero on any failure. Run by .github/workflows/supabase-keepalive.yml.
# Needs SUPABASE_URL and SUPABASE_ANON_KEY.
set -euo pipefail

fail() { echo "::error::$1"; exit 1; }

[ -n "${SUPABASE_URL:-}" ] && [ -n "${SUPABASE_ANON_KEY:-}" ] ||
  fail "Set the SUPABASE_URL and SUPABASE_ANON_KEY repository secrets."

HELP="The project may be paused: restore it at https://supabase.com/dashboard"

# Usage: request <path> [curl args...]; prints the body, fails on HTTP errors.
request() {
  local path=$1; shift
  curl -sS --fail-with-body --max-time 30 \
    --retry "${RETRIES:-4}" --retry-delay "${RETRY_DELAY:-15}" --retry-all-errors \
    -H "apikey: $SUPABASE_ANON_KEY" -H "Authorization: Bearer $SUPABASE_ANON_KEY" \
    "$@" "$SUPABASE_URL/rest/v1/$path"
}

written=$(request rpc/keepalive -X POST -H 'Content-Type: application/json' -d '{}') ||
  fail "Keep-alive write failed: ${written:-no response}. $HELP"
[[ "$written" =~ ^[0-9]+$ ]] || fail "Keep-alive write returned something unexpected: $written"

row=$(request 'keepalive?select=pings,pinged_at&id=eq.1') ||
  fail "Keep-alive read-back failed: ${row:-no response}. $HELP"
stored=$(jq -r '.[0].pings // empty' <<<"$row") || fail "Keep-alive read-back wasn't JSON: $row"
# Another run may have pinged in between, so a higher count is fine too.
[[ "$stored" =~ ^[0-9]+$ ]] && [ "$stored" -ge "$written" ] ||
  fail "Keep-alive write did not land: wrote $written, read back $row"

echo "Keep-alive OK: $row"

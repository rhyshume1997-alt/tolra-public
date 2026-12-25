#!/usr/bin/env bash
# Tests only. serve.sh <built dir> <run dir>: copies a finished production build, points the BROWSER side at the HTTP/2 front door (edge.mjs)
# and starts it on 127.0.0.1:3001 (or PORT, with its front door on FRONT) with the disposable local backend, so two versions can run side by side. The server side reads through edge.mjs's plain port 54399.
# Start first: node tests/perf/edge.mjs 3443:3001 54443:54321:18 54399:54321:18:plain
set -euo pipefail
src="$1"; run="$2"; repo="$(cd "$(dirname "$0")/../.." && pwd)"
set -a; . "$repo/.env.test.local"; set +a
case "$TEST_SUPABASE_URL" in http://127.0.0.1:*) ;; *) echo "loopback backend only" >&2; exit 1;; esac
mkdir -p "$run"
if [ ! -f "$run/.next/BUILD_ID" ]; then
  mkdir -p "$run/.next"; tar -C "$src/.next" --exclude=./cache -cf - . | tar -C "$run/.next" -xf -
  for f in public node_modules package.json next.config.mjs tests; do ln -sfn "$src/$f" "$run/$f"; done
  grep -rl "$TEST_SUPABASE_URL" "$run/.next/server" | xargs -r sed -i "s#$TEST_SUPABASE_URL#http://127.0.0.1:54399#g"
  { grep -rl "$TEST_SUPABASE_URL" "$run/.next/static" || true; ls "$run"/.next/*.json; } | xargs sed -i "s#$TEST_SUPABASE_URL#https://127.0.0.1:54443#g; s#ws://127.0.0.1:54321#wss://127.0.0.1:54443#g"
fi
cd "$run"
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=$TEST_SUPABASE_ANON_KEY SUPABASE_SERVICE_ROLE_KEY=$TEST_SUPABASE_SERVICE_ROLE_KEY
export NEXT_PUBLIC_SITE_URL=https://localhost:${FRONT:-3443} NEXT_TELEMETRY_DISABLED=1 RESEND_API_KEY=re_test_mock RESEND_BASE_URL=http://127.0.0.1:9 EMAIL_FROM="Tolra Test <noreply@example.test>" EMAIL_RESEND_ORG_IDS="" REQUIRE_ADMIN_MFA=false AI_HELPER_ENABLED=true AI_HELPER_PROVIDER=mock CRON_SECRET=perf-only INTEGRATIONS_ENCRYPTION_KEY="$(head -c 32 /dev/zero | base64)"
export E2E_BLOCKED_LOG=/dev/null NODE_OPTIONS="--require $repo/tests/support/no-network.cjs"
exec node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "${PORT:-3001}"

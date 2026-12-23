import { randomBytes } from "node:crypto";

import { defineConfig } from "@playwright/test";

import { E2E_BLOCKED_LOG, E2E_CRON_SECRET, E2E_MFA_PORT, E2E_MOCK_PORT, E2E_RESEND_ORGS_FILE } from "./tests/e2e/paths";
import { assertLoopbackUrl, isolatedBackend } from "./tests/support/isolation";

/**
 * Browser suite (audit B1). Runs only against the local disposable Supabase (`npm run test:backend`):
 *
 * - The app server is always started here, with the test backend's keys, a mock e-mail provider and an outbound
 *   network guard. An already running server is never reused, so a stray `next dev` pointed at production can't be
 *   picked up. E2E_BASE_URL (loopback only, never in CI) is for debugging against a server you started yourself;
 *   global setup still proves that server talks to the test backend.
 * - Without an isolated backend the run fails in global setup (no skipped tests). Listing tests (`--list`) needs
 *   no backend or credentials.
 * - The server serves a production build made against the test backend (NEXT_PUBLIC_* values are baked in at build
 *   time): set E2E_SKIP_BUILD=1 when the build already exists (CI builds it in an earlier step).
 */
const port = Number(process.env.E2E_PORT ?? 3001);
const external = process.env.E2E_BASE_URL;
if (external && process.env.CI) throw new Error("E2E_BASE_URL is not allowed in CI: the suite must start its own server");
// "localhost", not 127.0.0.1: `next start` builds its redirect URLs with localhost, and a host change would drop
// the session cookie mid-test.
const baseURL = external ? assertLoopbackUrl("E2E_BASE_URL", external) : `http://localhost:${port}`;

function serverEnv(): Record<string, string> | null {
  let backend;
  try {
    backend = isolatedBackend();
  } catch {
    return null; // global setup reports the isolation error; nothing is started.
  }
  return {
    NEXT_PUBLIC_SUPABASE_URL: backend.apiUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: backend.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: backend.serviceRoleKey,
    NEXT_PUBLIC_SITE_URL: baseURL,
    NEXT_TELEMETRY_DISABLED: "1",
    RESEND_API_KEY: "re_test_mock",
    RESEND_BASE_URL: `http://127.0.0.1:${E2E_MOCK_PORT}`,
    EMAIL_FROM: "Tolra Test <noreply@example.test>",
    // No wildcard: Resend is allowed only for the synthetic companies the fixtures name, one id per line in this file (tests/support/no-network.cjs
    // serves it as EMAIL_RESEND_ORG_IDS; tests/support/fixtures.ts createSyntheticWorld appends each company it creates).
    E2E_RESEND_ORGS_FILE,
    EMAIL_RESEND_ORG_IDS: "",
    COSTING_ENGINE_URL: "",
    COSTING_ENGINE_TOKEN: "",
    TENANT_ROOT_DOMAIN: "",
    NODE_OPTIONS: "--require ./tests/support/no-network.cjs",
    E2E_BLOCKED_LOG,
    // The daily cron route (/api/cron/daily) answers only a Bearer call with this value (tests/e2e/email-schedules.spec.ts); a placeholder for this server only.
    CRON_SECRET: E2E_CRON_SECRET,
    // The AI admin helper: on for this server, with the deterministic mock provider (no model, no network). Each company's own
    // switches still start off. The encryption key for the company API keys is made fresh for each run (a test value, never stored).
    AI_HELPER_ENABLED: "true",
    AI_HELPER_PROVIDER: "mock",
    INTEGRATIONS_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    // Xero: placeholder app settings so the Integrations routes treat Xero as set up (otherwise the batch route answers 503). Nothing here
    // reaches Xero: the no-network guard blocks outbound calls and no spec connects a real account (tests/e2e/xero-batch.spec.ts fakes a connection row).
    XERO_INVITE_REDIRECT_URIS: "https://tolra.example.test/api/integrations/invite/callback",
    XERO_CLIENT_ID: "e2e-xero-client-id",
    XERO_CLIENT_SECRET: "e2e-xero-client-secret",
    XERO_REDIRECT_URI: `${baseURL}/api/integrations/xero/callback`,
  };
}

// CI runs the suite as 3 shards on 3 runners: E2E_SHARD="N/3". Unset or empty = the whole suite (every local run and the --list in the web job).
function shardFromEnv(): { current: number; total: number } | undefined {
  const raw = process.env.E2E_SHARD ?? "";
  if (raw === "") return undefined;
  const m = /^([1-9])\/([1-9])$/.exec(raw);
  if (!m || Number(m[1]) > Number(m[2])) throw new Error(`E2E_SHARD must look like "1/3", got "${raw}"`);
  return { current: Number(m[1]), total: Number(m[2]) };
}

const env = external ? null : serverEnv();
const build = process.env.E2E_SKIP_BUILD === "1" ? "" : "npm run build && ";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: /.*\.spec\.ts/,
  // These ten cases use a separate required CI runner with provider mocks.
  testIgnore: ["**/reviewer/**"],
  globalSetup: "./tests/e2e/global-setup.ts",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  shard: shardFromEnv(),
  forbidOnly: Boolean(process.env.CI),
  reporter: [["list"]],
  use: {
    baseURL,
    headless: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    ...(process.env.E2E_CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH } } : {}),
  },
  webServer: env
    ? [
        {
          command: `${build}npx next start -H 127.0.0.1 -p ${port}`,
          url: `http://127.0.0.1:${port}/login`,
          reuseExistingServer: false,
          timeout: 300_000,
          env: { ...env, REQUIRE_ADMIN_MFA: "false" },
        },
        // The same build with the admin second step required (tests/e2e/admin-mfa.spec.ts). Starts after the build above.
        {
          command: `npx next start -H 127.0.0.1 -p ${E2E_MFA_PORT}`,
          url: `http://127.0.0.1:${E2E_MFA_PORT}/login`,
          reuseExistingServer: false,
          timeout: 300_000,
          env: { ...env, REQUIRE_ADMIN_MFA: "true", NEXT_PUBLIC_SITE_URL: `http://localhost:${E2E_MFA_PORT}` },
        },
      ]
    : undefined,
});

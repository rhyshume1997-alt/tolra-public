// Track F proposal proof (p191 onwards) on a THROWAWAY Postgres. Run manually after review: node scripts/test-supplier-side-proposals.mjs
// Never reads DATABASE_URL or connects to an existing server. Either Docker (postgres:17, as scripts/test-atomic-proposals.mjs) or, when
// TOLRA_PG_BIN names a local Postgres bin folder (initdb, pg_ctl), a new cluster in a new temp folder on 127.0.0.1, removed afterwards.
// Inputs: none. Outputs: the node:test result of tests/postgres/supplier-side.test.mjs (exit code).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const database = `tolra_supplier_${randomBytes(8).toString('hex')}`;
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (r.error || r.status !== 0) throw new Error(`${path.basename(cmd)} failed: ${r.error?.message ?? r.stderr}`);
  return r.stdout.trim();
};
const test = (url) => {
  const r = spawnSync(process.execPath, ['--test', 'tests/postgres/supplier-side.test.mjs'], {
    cwd: root, stdio: 'inherit', timeout: 300_000, env: { ...process.env, TOLRA_SUPPLIER_TEST_URL: url, TOLRA_SUPPLIER_TEST_DB: database },
  });
  if (r.error) throw r.error;
  return r.status ?? 1;
};

if (process.env.TOLRA_PG_BIN) {
  const bin = (name) => path.join(process.env.TOLRA_PG_BIN, process.platform === 'win32' ? `${name}.exe` : name);
  const dir = mkdtempSync(path.join(tmpdir(), 'tolra-supplier-'));
  const port = String(55000 + Math.floor(Math.random() * 4000));
  let started = false;
  try {
    run(bin('initdb'), ['-D', path.join(dir, 'data'), '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C']);
    // stdio 'ignore': on Windows the server inherits pg_ctl's output handles, so capturing them would wait for the server to exit.
    const start = spawnSync(bin('pg_ctl'), ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c listen_addresses=127.0.0.1`, '-l', path.join(dir, 'pg.log'), '-w', 'start'], { stdio: 'ignore', timeout: 60_000 });
    started = true;
    if (start.error || start.status !== 0) throw new Error('pg_ctl start failed (see the log in the temp folder).');
    run(bin('createdb'), ['-h', '127.0.0.1', '-p', port, '-U', 'postgres', database]);
    process.exitCode = test(`postgresql://postgres@127.0.0.1:${port}/${database}`);
  } finally {
    if (started) spawnSync(bin('pg_ctl'), ['-D', path.join(dir, 'data'), '-m', 'immediate', 'stop'], { stdio: 'ignore' });
    rmSync(dir, { recursive: true, force: true });
  }
} else {
  const name = `tolra-supplier-${randomBytes(8).toString('hex')}`;
  const password = randomBytes(24).toString('hex');
  let started = false;
  try {
    run('docker', ['run', '--detach', '--rm', '--name', name, '-e', `POSTGRES_PASSWORD=${password}`, '-e', `POSTGRES_DB=${database}`, '-p', '127.0.0.1::5432', 'postgres:17']);
    started = true;
    const deadline = Date.now() + 30_000;
    while (spawnSync('docker', ['exec', name, 'pg_isready', '-U', 'postgres', '-d', database], { stdio: 'ignore' }).status !== 0) {
      if (Date.now() >= deadline) throw new Error('Throwaway Postgres did not become ready.');
      await delay(150);
    }
    const binding = run('docker', ['port', name, '5432/tcp']);
    if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw new Error('Unexpected Docker port binding.');
    process.exitCode = test(`postgresql://postgres:${password}@${binding}/${database}`);
  } finally {
    if (started) spawnSync('docker', ['rm', '--force', name], { stdio: 'ignore' });
  }
}

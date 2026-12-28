// Password attempts (H1) and other limited requests (M4) that arrive at the same
// moment. pgTAP has a single
// connection, so it can't overlap calls: this starts a real, temporary Postgres
// on this computer and runs the actual migrations for the limits in it.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATIONS = path.resolve(__dirname, '../../../../supabase/migrations');
/** What these migrations need from Supabase and earlier migrations. */
const SETUP = `
  create role anon; create role authenticated; create role service_role;
  create role supabase_auth_admin;
  create schema auth;
  create table auth.users (id uuid primary key);
  create table public.rate_limit_counters (
    user_id uuid, action text, window_start timestamptz, hits integer,
    primary key (user_id, action, window_start));
  create function public.rate_limit_hit(p_user uuid, p_action text, p_max integer, p_window_seconds integer)
    returns void language sql as 'select';
`;

type Client = ReturnType<EmbeddedPostgres['getPgClient']>;
let server: EmbeddedPostgres;
let dir: string;
let started = false;
const clients: Client[] = [];

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

async function connect(): Promise<Client> {
  const c = server.getPgClient();
  await c.connect();
  clients.push(c);
  return c;
}

/** 'continue', or the HTTP code of the refusal. */
async function attempt(c: Client, user: string, valid: boolean): Promise<string> {
  const { rows } = await c.query(
    `select coalesce(r #>> '{error,http_code}', r ->> 'decision') as answer
       from public.hook_password_verification_attempt(
         jsonb_build_object('user_id', $1::text, 'valid', $2::boolean)) r`,
    [user, valid],
  );
  return (rows[0] as { answer: string }).answer;
}

/** One use of a limited action: 'ok', or the error code of the refusal. */
async function use(c: Client, user: string, action: string): Promise<string> {
  try {
    await c.query('select public.rate_limit_hit($1, $2, null, null)', [user, action]);
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code ?? 'unknown';
  }
}

/**
 * Attempts that really overlap: the first one is held open (not saved yet)
 * until all the others are running, then each is saved as it finishes.
 */
async function overlap(calls: ((c: Client) => Promise<string>)[]): Promise<string[]> {
  const [first, ...others] = await Promise.all(calls.map(() => connect()));
  await first!.query('begin');
  const answers = [await calls[0]!(first!)];
  const pending = others.map(async (c, i) => {
    await c.query('begin');
    const answer = await calls[i + 1]!(c);
    await c.query('commit');
    return answer;
  });
  const watcher = clients[0]!;
  await expect
    .poll(
      async () =>
        (
          await watcher.query(
            `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`,
          )
        ).rows[0].n,
      { timeout: 10_000 },
    )
    .toBe(others.length);
  await first!.query('commit');
  answers.push(...(await Promise.all(pending)));
  return answers.sort();
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'dg-lockout-'));
  server = new EmbeddedPostgres({
    databaseDir: path.join(dir, 'data'),
    port: await freePort(),
    user: 'postgres',
    password: 'local-test-only',
    persistent: false,
    onLog: () => undefined,
    onError: () => undefined,
  });
  await server.initialise();
  await server.start();
  started = true;
  const db = await connect();
  await db.query(SETUP);
  for (const file of readdirSync(MIGRATIONS).sort()) {
    if (/_sec_(login|rate)_limit/.test(file)) {
      await db.query(readFileSync(path.join(MIGRATIONS, file), 'utf8'));
    }
  }
}, 120_000);

afterAll(async () => {
  await Promise.all(clients.map((c) => c.end()));
  if (started) await server.stop();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, 60_000);

describe('password lockout with overlapping attempts', () => {
  const newUser = async (id: string) => {
    await clients[0]!.query('insert into auth.users (id) values ($1)', [id]);
    return id;
  };

  it('refuses the 6th of 6 wrong passwords on an account with no failures yet', async () => {
    const user = await newUser('00000000-0000-4000-8000-000000000001');
    const answers = await overlap(Array(6).fill((c: Client) => attempt(c, user, false)));
    expect(answers).toEqual(['429', ...Array(5).fill('continue')]);
    // The lock is still there, for the right password too.
    expect(await attempt(clients[0]!, user, true)).toBe('429');
  }, 30_000);

  it('answers a burst of 20 with 5 tries only', async () => {
    const user = await newUser('00000000-0000-4000-8000-000000000002');
    const answers = await overlap(Array(20).fill((c: Client) => attempt(c, user, false)));
    expect(answers.filter((a) => a === 'continue')).toHaveLength(5);
    expect(await attempt(clients[0]!, user, false)).toBe('429');
  }, 30_000);

  it('does not make other accounts wait', async () => {
    const [a, b] = [
      await newUser('00000000-0000-4000-8000-000000000003'),
      await newUser('00000000-0000-4000-8000-000000000004'),
    ];
    const [holder, other] = [await connect(), await connect()];
    await holder.query('begin');
    await attempt(holder, a, false);
    await other.query(`set lock_timeout = '2s'`);
    expect(await attempt(other, b, false)).toBe('continue');
    expect(
      (await other.query('select 1 from public.password_failures where user_id = $1', [b]))
        .rowCount,
    ).toBe(1);
    await holder.query('rollback');
  }, 30_000);
});

describe('rate limits with overlapping requests', () => {
  it('lets 20 of 25 AI photo requests through', async () => {
    const user = '00000000-0000-4000-8000-000000000005';
    const answers = await overlap(Array(25).fill((c: Client) => use(c, user, 'photo_analysis')));
    expect(answers.filter((a) => a === 'ok')).toHaveLength(20);
    expect(answers.filter((a) => a === 'DG429')).toHaveLength(5);
    // Used up for this person only.
    expect(await use(clients[0]!, user, 'photo_analysis')).toBe('DG429');
    expect(await use(clients[0]!, '00000000-0000-4000-8000-000000000006', 'photo_analysis')).toBe(
      'ok',
    );
  }, 30_000);
});

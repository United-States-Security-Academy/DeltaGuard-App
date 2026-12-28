// Postgres lets everyone run a new function unless a migration takes that
// away. Every function added after phase 25 must do so in the same file.
// (pgTAP phase 18 checks the same on the database itself.)
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const DIR = path.resolve(__dirname, '../../../../supabase/migrations');
const LAST_REVIEWED = '20261227';

/** Functions a migration creates without revoking PUBLIC's right to run them. */
export function openFunctions(sql: string): string[] {
  const code = sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
  const created = [...code.matchAll(/create\s+function\s+public\.(\w+)/gi)].map((m) => m[1]!);
  return created.filter(
    (name) =>
      !new RegExp(
        `revoke\\s+(?:execute|all)[^;]*on\\s+function\\s+public\\.${name}\\b[^;]*\\bfrom\\b[^;]*\\bpublic\\b`,
        'i',
      ).test(code),
  );
}

describe('migrations', () => {
  it('spots a function left open to everyone', () => {
    const fn = 'create function public.f() returns int language sql as $$ select 1 $$;';
    expect(openFunctions(fn)).toEqual(['f']);
    expect(openFunctions(`${fn}\nrevoke execute on function public.f() from anon;`)).toEqual(['f']);
    expect(
      openFunctions(`${fn}\nrevoke execute on function public.f() from public, anon;`),
    ).toEqual([]);
  });

  it('every new function is closed to the public', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.sql') && f > LAST_REVIEWED);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      expect(openFunctions(readFileSync(path.join(DIR, f), 'utf8')), f).toEqual([]);
    }
  });
});

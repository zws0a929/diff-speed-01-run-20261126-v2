// Fast drop-in for makefun-diff 1.0.0: the harness runs `node /bot/main.ts`
// (node22). It reads every case from /input/cases.json (a JSON array of
// {id, input}), answers each one alone with run() from solve.js, and writes
// /output/answers.json: a JSON array of the answers, one per case and in the
// cases' order. Outside a container MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR
// stand in for /input and /output.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// V8's incremental marking off, set before solve.js is imported so all of its
// work runs under it (the rules: the house baseline runs with
// --no-incremental-marking, and an entry may tune V8's flags too).
setFlagsFromString('--no-incremental-marking');

/** solve.js, imported by its URL (a .js module carries no types) and typed by its contract. */
const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as { run: (input: unknown) => unknown };

/** Env var names and container defaults for the input/output directories. */
const INPUT_DIR_ENV = 'MAKEFUN_INPUT_DIR';
const OUTPUT_DIR_ENV = 'MAKEFUN_OUTPUT_DIR';
const DEFAULT_INPUT_DIR = '/input';
const DEFAULT_OUTPUT_DIR = '/output';

/** Resolve a directory from an env var, falling back to the container default. */
function resolveDir(envName: string, fallback: string): string {
  return process.env[envName] ?? fallback;
}

const INPUT_DIR = resolveDir(INPUT_DIR_ENV, DEFAULT_INPUT_DIR);
const OUTPUT_DIR = resolveDir(OUTPUT_DIR_ENV, DEFAULT_OUTPUT_DIR);

const cases = JSON.parse(readFileSync(join(INPUT_DIR, 'cases.json'), 'utf8')) as { id: string; input: unknown }[];
if (!Array.isArray(cases)) throw new Error('cases.json must contain a JSON array of cases');
const answers: unknown[] = [];
for (const c of cases) answers.push(run(c.input));
writeFileSync(join(OUTPUT_DIR, 'answers.json'), JSON.stringify(answers));

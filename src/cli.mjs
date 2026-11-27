#!/usr/bin/env node
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { renderReport } from './html.mjs';
import { rehearse } from './rehearsal.mjs';

const HELP = `RolloutTape · Rehearse SQLite migration interleavings.

Usage:
  node src/cli.mjs demo [--html report.html] [--json report.json]
  node src/cli.mjs check PLAN.json [--max-runs 128] [--schedule STEP,STEP] [--html report.html] [--json report.json]

Exit codes for check:
  0  All schedules in scope passed
  1  A schedule failed
  2  Invalid input or an operational error
  3  Exploration stopped at its limit with no failures found
`;

function load(file) {
  const data = readFileSync(file, 'utf8');
  if (Buffer.byteLength(data) > 1_000_000) throw new Error('Plan files must be at most 1 MB');
  return JSON.parse(data.replace(/^\uFEFF/, ''));
}

function identity(path) {
  const absolute = resolve(path);
  let canonical;
  try {
    canonical = realpathSync(absolute);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    canonical = absolute;
  }
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

function exportReports(data, options, inputFiles) {
  const outputs = [options.html, options.json].filter(file => file !== undefined);
  if (outputs.some(file => !file.trim())) throw new Error('Report output paths must be nonempty');
  const identities = [...inputFiles, ...outputs].map(identity);
  if (new Set(identities).size !== identities.length) throw new Error('Input and report paths must be distinct');
  if (options.html) write(options.html, renderReport(data));
  if (options.json) write(options.json, JSON.stringify(data, null, 2) + '\n');
}

function write(path, contents) {
  const directory = dirname(resolve(path));
  mkdirSync(directory, { recursive: true });
  const staging = mkdtempSync(join(directory, '.rollout-tape-'));
  const temporaryFile = join(staging, 'report');
  try {
    writeFileSync(temporaryFile, contents, 'utf8');
    renameSync(temporaryFile, path);
  } finally {
    try { unlinkSync(temporaryFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    rmdirSync(staging);
  }
  console.log(`Saved ${path}`);
}

function demo(options) {
  const beforeFile = fileURLToPath(new URL('../examples/backfill-race.json', import.meta.url));
  const afterFile = fileURLToPath(new URL('../examples/backfill-fixed.json', import.meta.url));
  const before = rehearse(load(beforeFile));
  const fixedPlan = load(afterFile);
  const fixed = rehearse(fixedPlan);
  const focus = before.tapes.find(tape => tape.status === 'failed');
  if (!focus || fixed.failed || !fixed.complete) throw new Error('The race demo no longer reproduces as expected');
  const paired = rehearse(fixedPlan, { schedule: focus.order });
  fixed.tapes = paired.tapes;

  console.log(`Original: ${before.failed}/${before.explored} schedules failed. Guarded: ${fixed.failed}/${fixed.explored} failed.`);
  console.log(`Reproduce: ${focus.order.join(',')}`);
  exportReports({ version: 1, title: before.title, description: before.description,
    variants: [{ label: 'Original migration', ...before }, { label: 'Guarded backfill', ...fixed }] },
  options, [beforeFile, afterFile]);
  return 0;
}

function check(file, options) {
  const schedule = options.schedule?.split(',').map(id => id.trim());
  const max = options['max-runs'];
  if (max !== undefined && !/^\d+$/.test(max)) throw new Error('--max-runs must be an integer from 1 to 1000');
  const result = rehearse(load(file), { maxRuns: max === undefined ? undefined : Number(max), schedule });
  const prefix = schedule ? 'Replayed chosen schedule' : `Explored ${result.explored}/${result.total} schedules`;
  console.log(`${prefix} · ${result.passed} passed · ${result.failed} failed`);
  const failure = result.tapes.find(tape => tape.status === 'failed');
  if (failure) {
    const last = failure.frames.at(-1);
    console.log(`${last.stage} / ${last.label}: ${last.error}`);
    console.log(`Reproduce: --schedule ${failure.order.join(',')}`);
  }
  exportReports({ version: 1, title: result.title, description: result.description,
    variants: [{ label: 'Migration', ...result }] }, options, [file]);
  if (failure) return 1;
  return result.complete || schedule ? 0 : 3;
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, html: { type: 'string' }, json: { type: 'string' },
    'max-runs': { type: 'string' }, schedule: { type: 'string' },
  } });
  const [command, file] = positionals;
  if (values.help || !command) console.log(HELP);
  else if (command === 'demo' && positionals.length === 1 && values['max-runs'] === undefined && values.schedule === undefined) {
    process.exitCode = demo(values);
  } else if (command === 'check' && positionals.length === 2) {
    process.exitCode = check(file, values);
  } else throw new Error('Expected demo or check PLAN.json. Use --help for usage.');
} catch (error) {
  console.error(`RolloutTape: ${error.message}`);
  process.exitCode = 2;
}

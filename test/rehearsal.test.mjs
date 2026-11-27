import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { renderReport } from '../src/html.mjs';
import { countSchedules, enumerateSchedules, validatePlan } from '../src/plan.mjs';
import { rehearse } from '../src/rehearsal.mjs';

const load = name => JSON.parse(readFileSync(new URL(`../examples/${name}.json`, import.meta.url), 'utf8'));
const raceOrder = ['expand', 'snapshot', 'edit', 'apply', 'contract'];

test('finds the stale snapshot among all legal orders and replays the same order with the fix', () => {
  const result = rehearse(load('backfill-race'));
  assert.equal(result.explored, 3);
  assert.equal(result.failed, 1);
  assert.equal(result.passed, 2);
  assert.equal(result.complete, true);
  const [failure] = result.tapes;
  assert.deepEqual(failure.order, raceOrder);
  assert.equal(failure.skipped, 2);
  assert.deepEqual(failure.frames.at(-1).actual, [
    { id: 1, email: 'ava.new@example.test', contact_email: 'ava@example.test' },
  ]);

  const fixed = load('backfill-fixed');
  assert.equal(rehearse(fixed).passed, 3);
  const replay = rehearse(fixed, { schedule: raceOrder });
  assert.equal(replay.scope, 'replay');
  assert.deepEqual(replay.tapes[0].order, raceOrder);
  assert.deepEqual(replay.tapes[0].frames.at(-1).actual, [{ contact_email: 'ava.new@example.test' }]);
});

test('counts schedules across stages and preserves the order inside each lane', () => {
  const before = load('backfill-race');
  before.stages[2].lanes.push({ label: 'Cleanup audit', steps: [{
    id: 'audit', label: 'Audit', sql: 'SELECT 1;',
  }] });
  const plan = validatePlan(before);
  const orders = [...enumerateSchedules(plan)];
  assert.equal(countSchedules(plan), 6n);
  assert.equal(new Set(orders.map(order => order.join(','))).size, 6);
  for (const order of orders) {
    assert.equal(order[0], 'expand');
    assert.ok(order.indexOf('snapshot') < order.indexOf('apply'));
    assert.deepEqual(order.slice(4).sort(), ['audit', 'contract']);
  }
  assert.throws(() => rehearse(plan, { schedule: ['expand', 'apply', 'snapshot', 'edit', 'contract', 'audit'] }),
    /Invalid schedule at step 2/);
});

test('rolls back a failed multi-statement step before recording its snapshot', () => {
  const plan = load('backfill-race');
  plan.stages[0].lanes[0].steps[0].sql = 'DELETE FROM accounts; BAD SQL;';
  const { tapes: [tape] } = rehearse(plan, { schedule: raceOrder });
  assert.equal(tape.status, 'failed');
  assert.equal(tape.frames.at(-1).watches[0].rows.length, 2);
});

test('keeps checks and watches read-only and rejects external database attachment', () => {
  const plan = load('backfill-race');
  plan.watch[0].query = 'DELETE FROM accounts RETURNING id';
  const outcome = rehearse(plan, { schedule: ['expand', 'snapshot', 'apply', 'edit', 'contract'] });
  assert.equal(outcome.passed, 1);
  assert.match(outcome.tapes[0].frames[0].watches[0].error, /authoriz/);

  plan.stages[1].checks[0].query = 'DELETE FROM accounts RETURNING id';
  assert.match(rehearse(plan, { maxRuns: 1 }).tapes[0].frames.at(-1).error, /authoriz/);
  plan.setup += "\nATTACH DATABASE ':memory:' AS extra;";
  assert.throws(() => rehearse(plan), /Setup failed.*authoriz/);
});

test('reports a bounded exploration separately from proof over the declared schedules', () => {
  const plan = load('backfill-race');
  const limited = rehearse(plan, { maxRuns: 1 });
  assert.equal(limited.total, '3');
  assert.equal(limited.complete, false);
  assert.equal(limited.failed, 0);
  assert.equal(limited.passed, 1);
  const cli = (...args) => spawnSync(process.execPath, ['src/cli.mjs', 'check', ...args], { encoding: 'utf8' });
  assert.equal(cli('examples/backfill-race.json', '--max-runs', '1').status, 3);
  assert.equal(cli('examples/backfill-race.json').status, 1);
  assert.equal(cli('examples/backfill-fixed.json').status, 0);
  assert.equal(cli('examples/backfill-fixed.json', '--max-runs', '0').status, 2);
  assert.equal(cli('examples/backfill-fixed.json', '--json', 'examples/backfill-fixed.json').status, 2);
});

test('keeps fixture text inside the HTML data payload', () => {
  const title = '</script><script>unexpected()</script>';
  const html = renderReport({ title, variants: [] });
  const payload = html.match(/<script type="application\/json" id="report-data">([^<]*)<\/script>/)?.[1];
  assert.equal(JSON.parse(payload).title, title);
  assert.ok(!html.includes('<script>unexpected()'));
});

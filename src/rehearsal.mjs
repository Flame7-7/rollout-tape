import { DatabaseSync, constants } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { compileSchedule, countSchedules, enumerateSchedules, validatePlan } from './plan.mjs';

const READ_ACTIONS = new Set([
  constants.SQLITE_READ, constants.SQLITE_SELECT, constants.SQLITE_FUNCTION, constants.SQLITE_RECURSIVE,
]);
const DISALLOWED_ACTIONS = new Set([
  constants.SQLITE_ATTACH, constants.SQLITE_DETACH, constants.SQLITE_PRAGMA,
  constants.SQLITE_CREATE_VTABLE, constants.SQLITE_DROP_VTABLE,
  constants.SQLITE_TRANSACTION, constants.SQLITE_SAVEPOINT,
]);

function jsonValue(value) {
  if (typeof value === 'bigint') {
    const asNumber = Number(value);
    return Number.isSafeInteger(asNumber) ? asNumber : { integer: value.toString() };
  }
  if (value instanceof Uint8Array) return { blob: Buffer.from(value).toString('hex') };
  if (typeof value === 'number' && !Number.isFinite(value)) return { real: String(value) };
  return Object.is(value, -0) ? 0 : value;
}

function openDatabase() {
  const db = new DatabaseSync(':memory:', {
    enableForeignKeyConstraints: true, allowExtension: false, defensive: true,
  });
  db.exec('PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY;');

  let reading = false;
  let transactionControl = false;
  db.setAuthorizer(action => {
    if (transactionControl) return constants.SQLITE_OK;
    const allowed = reading ? READ_ACTIONS.has(action) : !DISALLOWED_ACTIONS.has(action);
    return allowed ? constants.SQLITE_OK : constants.SQLITE_DENY;
  });

  function control(sql) {
    transactionControl = true;
    try { db.exec(sql); } finally { transactionControl = false; }
  }

  return {
    exec(sql) {
      control('SAVEPOINT rollout_tape');
      try {
        db.exec(sql);
      } catch (error) {
        if (db.isTransaction) control('ROLLBACK TO rollout_tape; RELEASE rollout_tape');
        throw error;
      }
      try {
        control('RELEASE rollout_tape');
      } catch (error) {
        if (db.isTransaction) control('ROLLBACK TO rollout_tape; RELEASE rollout_tape');
        throw error;
      }
    },
    read(sql, limit) {
      reading = true;
      try {
        const statement = db.prepare(sql);
        statement.setReadBigInts(true);
        const rows = [];
        for (const row of statement.iterate()) {
          if (rows.length === limit) return { rows, clipped: true };
          rows.push(Object.fromEntries(Object.entries(row).map(([key, value]) => [key, jsonValue(value)])));
        }
        return { rows, clipped: false };
      } finally {
        reading = false;
      }
    },
    close() { db.close(); },
  };
}

function takeSnapshot(db, watches) {
  return watches.map(watch => {
    try {
      return { label: watch.label, ...db.read(watch.query, 8) };
    } catch (error) {
      return { label: watch.label, error: error.message };
    }
  });
}

function runSchedule(plan, order) {
  const timeline = compileSchedule(plan, order);
  const db = openDatabase();
  try {
    try { db.exec(plan.setup); } catch (error) { throw new Error(`Setup failed: ${error.message}`); }
    const frames = [{ kind: 'setup', stage: 'Setup', stageIndex: -1, lane: 'Database',
      label: 'Load fixture', sql: plan.setup, status: 'passed', watches: takeSnapshot(db, plan.watch ?? []) }];

    for (const item of timeline) {
      const { sql, query, expect, ...details } = item;
      const frame = { ...details, sql: sql ?? query, status: 'passed' };
      if (item.kind === 'check') frame.expected = expect;
      try {
        if (item.kind === 'sql') {
          db.exec(sql);
        } else {
          const { rows, clipped } = db.read(query, 1000);
          frame.actual = rows;
          if (clipped) throw new Error('Check returned more than 1,000 rows');
          if (!isDeepStrictEqual(rows, expect)) throw new Error('Observed rows differ from expected rows');
        }
      } catch (error) {
        frame.status = 'failed';
        frame.error = error.message;
      }
      frame.watches = takeSnapshot(db, plan.watch ?? []);
      frames.push(frame);
      if (frame.status === 'failed') {
        return { status: 'failed', order, frames, skipped: timeline.length + 1 - frames.length };
      }
    }
    return { status: 'passed', order, frames, skipped: 0 };
  } finally {
    db.close();
  }
}

export function rehearse(input, { maxRuns = 128, schedule } = {}) {
  const plan = validatePlan(input);
  if (!Number.isSafeInteger(maxRuns) || maxRuns < 1 || maxRuns > 1000) {
    throw new Error('--max-runs must be an integer from 1 to 1000');
  }

  const total = countSchedules(plan);
  const results = { title: plan.title, description: plan.description ?? '', scope: schedule ? 'replay' : 'explore',
    total: total.toString(), explored: 0, passed: 0, failed: 0, tapes: [] };
  let firstPassed;
  let firstFailed;
  const schedules = schedule ? [schedule] : enumerateSchedules(plan);

  for (const order of schedules) {
    if (results.explored >= maxRuns) break;
    const tape = runSchedule(plan, order);
    results.explored += 1;
    results[tape.status] += 1;
    if (tape.status === 'passed') firstPassed ??= tape;
    else firstFailed ??= tape;
  }

  results.tapes = [firstFailed, firstPassed].filter(Boolean);
  results.complete = BigInt(results.explored) === total;
  return results;
}

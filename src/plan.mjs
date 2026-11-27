const ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function object(value, path) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), `${path} must be an object`);
  return value;
}

function list(value, path, min, max) {
  requireValue(Array.isArray(value) && value.length >= min && value.length <= max,
    `${path} must contain ${min}–${max} items`);
  return value;
}

function string(value, path, limit) {
  requireValue(typeof value === 'string' && value.trim() && value.length <= limit,
    `${path} must be nonempty text of at most ${limit} characters`);
  return value;
}

export function validatePlan(plan) {
  object(plan, 'Plan');
  requireValue(plan.version === 1, 'Plan version must be 1');
  string(plan.title, 'title', 100);
  if (plan.description !== undefined) string(plan.description, 'description', 500);
  string(plan.setup, 'setup', 100_000);

  const ids = new Set();
  let checks = 0;
  function checkQuery(item, path) {
    object(item, path);
    string(item.label, `${path}.label`, 100);
    string(item.query, `${path}.query`, 20_000);
  }

  list(plan.watch ?? [], 'watch', 0, 4).forEach((item, index) => checkQuery(item, `watch[${index}]`));
  list(plan.stages, 'stages', 1, 12).forEach((stage, stageIndex) => {
    const path = `stages[${stageIndex}]`;
    object(stage, path);
    string(stage.label, `${path}.label`, 100);
    const lanes = new Set();

    list(stage.lanes, `${path}.lanes`, 1, 8).forEach((lane, laneIndex) => {
      const lanePath = `${path}.lanes[${laneIndex}]`;
      object(lane, lanePath);
      string(lane.label, `${lanePath}.label`, 48);
      requireValue(!lanes.has(lane.label), `Duplicate lane label in ${path}: ${lane.label}`);
      lanes.add(lane.label);
      list(lane.steps, `${lanePath}.steps`, 1, 32).forEach((step, stepIndex) => {
        const stepPath = `${lanePath}.steps[${stepIndex}]`;
        object(step, stepPath);
        requireValue(typeof step.id === 'string' && ID.test(step.id), `${stepPath}.id is invalid`);
        requireValue(!ids.has(step.id), `Duplicate step id: ${step.id}`);
        ids.add(step.id);
        string(step.label, `${stepPath}.label`, 100);
        string(step.sql, `${stepPath}.sql`, 20_000);
      });
    });

    list(stage.checks ?? [], `${path}.checks`, 0, 12).forEach((item, index) => {
      const checkPath = `${path}.checks[${index}]`;
      checkQuery(item, checkPath);
      list(item.expect, `${checkPath}.expect`, 0, 1000).forEach((row, rowIndex) =>
        object(row, `${checkPath}.expect[${rowIndex}]`));
      checks += 1;
    });
  });
  requireValue(ids.size <= 64, 'A plan may have at most 64 SQL steps');
  requireValue(checks > 0, 'A plan must declare at least one check');
  return plan;
}

function binomial(n, k) {
  let value = 1n;
  for (let i = 1n; i <= k; i += 1n) value = value * (n - i + 1n) / i;
  return value;
}

export function countSchedules(plan) {
  return plan.stages.reduce((total, stage) => {
    let seen = 0n;
    for (const lane of stage.lanes) {
      const length = BigInt(lane.steps.length);
      total *= binomial(seen + length, length);
      seen += length;
    }
    return total;
  }, 1n);
}

// Pick the next ready step from each lane in declaration order.
export function* enumerateSchedules(plan) {
  const order = [];
  function* visitStage(stageIndex) {
    const stage = plan.stages[stageIndex];
    if (!stage) {
      yield order.slice();
      return;
    }

    const positions = stage.lanes.map(() => 0);
    const size = stage.lanes.reduce((sum, lane) => sum + lane.steps.length, 0);
    function* visitStep(remaining) {
      if (remaining === 0) {
        yield* visitStage(stageIndex + 1);
        return;
      }
      for (const [index, lane] of stage.lanes.entries()) {
        const step = lane.steps[positions[index]];
        if (!step) continue;
        positions[index] += 1;
        order.push(step.id);
        yield* visitStep(remaining - 1);
        order.pop();
        positions[index] -= 1;
      }
    }
    yield* visitStep(size);
  }
  yield* visitStage(0);
}

export function compileSchedule(plan, order) {
  let position = 0;
  const frames = [];
  for (const [stageIndex, stage] of plan.stages.entries()) {
    const ready = new Map(stage.lanes.map(lane => [lane, 0]));
    const size = stage.lanes.reduce((sum, lane) => sum + lane.steps.length, 0);
    for (let index = 0; index < size; index += 1) {
      const id = order[position];
      const lane = stage.lanes.find(candidate => candidate.steps[ready.get(candidate)]?.id === id);
      requireValue(lane, `Invalid schedule at step ${position + 1}: ${id ?? '(missing)'}`);
      const step = lane.steps[ready.get(lane)];
      ready.set(lane, ready.get(lane) + 1);
      frames.push({ id: step.id, label: step.label, sql: step.sql, kind: 'sql',
        stage: stage.label, stageIndex, lane: lane.label });
      position += 1;
    }
    for (const check of stage.checks ?? []) {
      frames.push({ label: check.label, query: check.query, expect: check.expect, kind: 'check',
        stage: stage.label, stageIndex, lane: 'Check' });
    }
  }
  requireValue(position === order.length, 'Invalid schedule: extra steps');
  return frames;
}

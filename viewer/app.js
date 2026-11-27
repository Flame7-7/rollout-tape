(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const report = JSON.parse(byId('report-data').textContent);
  let variantIndex = 0;
  let tapeIndex = 0;
  let frameIndex = 0;
  let playback = null;
  let stepButtons = [];

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function variant() { return report.variants[variantIndex]; }
  function tape() { return variant().tapes[tapeIndex]; }
  function frame() { return tape().frames[frameIndex]; }

  function statusTag(status, text) { return element('span', text, `status-tag ${status}`); }

  function summary(item) {
    if (item.scope === 'replay') return '1 chosen schedule';
    return `${item.explored} of ${item.total} schedules explored`;
  }

  function renderVariants() {
    const tabs = report.variants.map((item, index) => {
      const interactive = report.variants.length > 1;
      const tab = element(interactive ? 'button' : 'div', undefined, 'variant');
      if (interactive) {
        tab.type = 'button';
        tab.setAttribute('aria-pressed', String(index === variantIndex));
        tab.addEventListener('click', () => selectVariant(index));
      }
      const caption = element('div');
      caption.append(element('span', item.label, 'variant-name'),
        element('span', summary(item), 'variant-coverage'));
      const status = item.failed ? ['failed', `${item.failed} failed`]
        : item.complete || item.scope === 'replay' ? ['passed', `${item.passed} passed`]
        : ['partial', 'Partial coverage'];
      tab.append(caption, statusTag(...status));
      return tab;
    });
    byId('variants').replaceChildren(...tabs);
  }

  function selectVariant(index) {
    if (index === variantIndex) return;
    const anchor = frame();
    pause();
    variantIndex = index;
    tapeIndex = 0;
    const sameStep = tape().frames.findIndex(candidate => anchor.id ? candidate.id === anchor.id
      : candidate.kind === anchor.kind && candidate.stageIndex === anchor.stageIndex && candidate.label === anchor.label);
    frameIndex = sameStep === -1 ? tape().frames.length - 1 : sameStep;
    byId('report-description').textContent = variant().description;
    Array.from(byId('variants').children).forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === index)));
    renderTape();
  }

  function renderTape() {
    const options = variant().tapes.map((item, index) => {
      const name = item.status === 'failed' ? 'Failing schedule' : 'Passing schedule';
      const option = element('option', name);
      option.value = String(index);
      return option;
    });
    const picker = byId('tape');
    picker.replaceChildren(...options);
    picker.value = String(tapeIndex);
    byId('tape-picker').hidden = options.length < 2;
    byId('coverage').textContent = tape().status === 'failed' ? 'Stopped at the first failure' : 'Reached the last step';
    byId('copy-status').textContent = '';
    byId('copy-order-field')?.remove();

    const groups = [];
    stepButtons = [];
    let lastStage;
    let steps;
    for (const [index, current] of tape().frames.entries()) {
      if (lastStage !== current.stageIndex) {
        const group = element('section', undefined, 'stage-group');
        steps = element('ol');
        group.append(element('p', current.stage, 'stage-label'), steps);
        groups.push(group);
        lastStage = current.stageIndex;
      }
      const item = element('li');
      const button = element('button', undefined, `step ${current.status}`);
      button.type = 'button';
      button.setAttribute('aria-label', `${current.label}, ${current.lane}, ${current.status}`);
      const icon = element('span', current.status === 'failed' ? '×' : '✓', 'step-icon');
      icon.setAttribute('aria-hidden', 'true');
      button.append(icon, element('span', current.label, 'step-name'), element('span', current.lane, 'actor'));
      button.addEventListener('click', () => seek(index));
      item.append(button);
      steps.append(item);
      stepButtons.push(button);
    }

    if (tape().skipped) {
      groups.push(element('p', `${tape().skipped} later ${tape().skipped === 1 ? 'step' : 'steps'} skipped`, 'skipped'));
    }
    byId('timeline').replaceChildren(...groups);
    byId('scrub').max = String(tape().frames.length - 1);
    renderFrame();
  }

  function valueText(value) {
    if (value === null) return 'NULL';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }

  function dataCard(title, rows, options = {}) {
    const card = element('section', undefined, 'data-card');
    card.append(element('h3', title));
    if (!rows?.length) {
      card.append(element('p', options.error ?? (rows ? 'No rows' : 'Unavailable')));
      return card;
    }

    const visible = rows.slice(0, 20);
    const columns = Array.from(new Set(visible.flatMap(row => Object.keys(row))));
    const table = element('table');
    const header = table.createTHead().insertRow();
    for (const key of columns) {
      const heading = element('th', key);
      heading.scope = 'col';
      header.append(heading);
    }
    const body = table.createTBody();
    visible.forEach((row, index) => {
      const tr = body.insertRow();
      for (const key of columns) {
        const cell = tr.insertCell();
        cell.textContent = Object.hasOwn(row, key) ? valueText(row[key]) : '—';
        if (options.compare && JSON.stringify(row[key]) !== JSON.stringify(options.compare[index]?.[key])) {
          cell.className = 'changed';
        }
      }
    });
    const scroll = element('div', undefined, 'table-scroll');
    scroll.append(table);
    card.append(scroll);
    if (options.clipped || rows.length > visible.length) card.append(element('p', `Showing the first ${visible.length} rows`));
    return card;
  }

  function renderFrame() {
    const current = frame();
    byId('frame-context').textContent = `${current.stage} / ${current.lane}`;
    byId('frame-title').textContent = current.label;
    const result = byId('frame-result');
    result.className = `status-tag ${current.status}`;
    result.textContent = current.status === 'failed' ? 'Failed' : 'Passed';
    stepButtons.forEach((button, index) => {
      if (index === frameIndex) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    });

    const detail = byId('detail');
    detail.replaceChildren();
    if (current.error) detail.append(element('p', current.error, 'notice'));
    if (current.kind === 'check') {
      const compare = current.status === 'failed' ? current.expected : undefined;
      const cards = element('div', undefined, 'observations');
      cards.append(dataCard('Observed', current.actual, { compare }), dataCard('Expected', current.expected));
      detail.append(cards);
    }

    const sql = element('details', undefined, 'sql');
    sql.open = true;
    const code = element('pre');
    code.append(element('code', current.sql));
    sql.append(element('summary', 'SQL'), code);
    detail.append(sql);

    if (current.watches.length) {
      const list = element('div', undefined, 'watch-list');
      for (const watch of current.watches) {
        list.append(dataCard(watch.label, watch.rows, { clipped: watch.clipped, error: watch.error }));
      }
      detail.append(list);
    }
    byId('previous').disabled = frameIndex === 0;
    byId('next').disabled = frameIndex === tape().frames.length - 1;
    byId('scrub').value = String(frameIndex);
    byId('position').textContent = `${frameIndex + 1} / ${tape().frames.length}`;
  }

  function pause() {
    clearInterval(playback);
    playback = null;
    byId('play').textContent = 'Play';
  }

  function seek(index) {
    pause();
    frameIndex = index;
    renderFrame();
  }

  byId('report-title').textContent = report.title;
  byId('report-description').textContent = report.description;
  byId('tape').addEventListener('change', event => {
    pause();
    tapeIndex = Number(event.target.value);
    frameIndex = tape().status === 'failed' ? tape().frames.length - 1 : 0;
    renderTape();
  });
  byId('previous').addEventListener('click', () => seek(frameIndex - 1));
  byId('next').addEventListener('click', () => seek(frameIndex + 1));
  byId('scrub').addEventListener('input', event => seek(Number(event.target.value)));
  byId('play').addEventListener('click', () => {
    if (playback !== null) return pause();
    if (frameIndex === tape().frames.length - 1) seek(0);
    byId('play').textContent = 'Pause';
    playback = setInterval(() => {
      frameIndex += 1;
      renderFrame();
      if (frameIndex === tape().frames.length - 1) pause();
    }, 850);
  });
  byId('copy').addEventListener('click', async () => {
    const order = tape().order.join(',');
    try {
      await navigator.clipboard.writeText(order);
      byId('copy-status').textContent = 'Copied';
    } catch {
      byId('copy-order-field')?.remove();
      const field = element('input', undefined, 'copy-field');
      field.id = 'copy-order-field';
      field.readOnly = true;
      field.value = order;
      field.setAttribute('aria-label', 'Schedule step IDs');
      byId('copy').parentElement.append(field);
      field.select();
      byId('copy-status').textContent = 'Selected';
    }
  });

  frameIndex = tape().status === 'failed' ? tape().frames.length - 1 : 0;
  renderVariants();
  renderTape();
})();

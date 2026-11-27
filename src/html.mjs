import { readFileSync } from 'node:fs';

export function renderReport(data) {
  const read = name => readFileSync(new URL(`../viewer/${name}`, import.meta.url), 'utf8');
  const safeJson = JSON.stringify(data).replaceAll('<', '\\u003c');
  const title = data.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const embedded = {
    __REPORT_CSS__: read('style.css'), __REPORT_JS__: read('app.js'),
    __REPORT_DATA__: safeJson, __REPORT_TITLE__: title,
  };
  return read('index.html').replace(/__(?:REPORT_CSS|REPORT_JS|REPORT_DATA|REPORT_TITLE)__/g,
    token => embedded[token]);
}

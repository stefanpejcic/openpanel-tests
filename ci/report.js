// prints how many tests passed and the first error line of each that didn't, from Playwright's JSON report
const fs = require('fs');
let data;
try { data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')); } catch (e) { console.log(`No results: ${e.message}`); process.exit(0); }
const st = data.stats || {}, rows = [];
const esc = s => String(s).replace(/\|/g, '\\|');
const walk = suite => {
  for (const spec of suite.specs || []) for (const t of spec.tests || []) {
    if (t.status !== 'unexpected') continue;
    const r = (t.results || []).at(-1) || {};
    const err = ((r.error || {}).message || '').replace(/\x1b\[[0-9;]*m/g, '').split('\n')[0].slice(0, 200);
    rows.push(`| \`${esc(spec.file.replace(/^tests\//, ''))}\` | ${esc(spec.title)} | ${esc(err)} |`);
  }
  for (const c of suite.suites || []) walk(c);
};
(data.suites || []).forEach(walk);
console.log(`**${st.expected || 0} passed, ${st.unexpected || 0} failed, ${st.flaky || 0} flaky**, ${st.skipped || 0} skipped or not run, ${Math.round((st.duration || 0) / 60000)} min\n`);
for (const e of (data.errors || []).slice(0, 5)) console.log(`- ${esc((e.message || '').split('\n')[0])}`);
if (rows.length) console.log(['| spec | test | first error line |', '|---|---|---|', ...rows].join('\n'));

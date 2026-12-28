import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

// Static dependency closure: excludes optional dynamic imports and includes
// shared entry dependencies once. This measures bytes, not user load time.
const root = resolve('dist');
const manifest = JSON.parse(readFileSync(resolve(root, '.vite/manifest.json'), 'utf8'));
const entryKey = Object.keys(manifest).find(key => manifest[key].isEntry);
const report = {};
// Measure actual route modules from App.tsx; src/pages also contains unused
// legacy screens that intentionally have no build-manifest entry.
const appSource = readFileSync(resolve('src/App.tsx'), 'utf8');
const routeSources = [...appSource.matchAll(/import\(['"]\.\/pages\/([^'"]+)['"]\)/g)]
  .map(match => `src/pages/${match[1]}.tsx`);
const routes = [[entryKey, entryKey], ...routeSources
  .map(source => {
  const routeName = source.split('/').at(-1).replace(/\.tsx$/, '');
  const key = manifest[source] ? source : Object.keys(manifest).find(key => manifest[key].isDynamicEntry && manifest[key].name === routeName);
  if (!key) throw new Error(`Missing route in build manifest: ${source}`);
  return [source, key];
})];
for (const [source, key] of routes) {
  const visited = new Set();
  const files = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    const chunk = manifest[id];
    files.add(chunk.file);
    for (const css of chunk.css ?? []) files.add(css);
    for (const dependency of chunk.imports ?? []) visit(dependency);
  }
  visit(entryKey);
  visit(key);
  let js = 0;
  let css = 0;
  for (const file of files) {
    const bytes = gzipSync(readFileSync(resolve(root, file))).length;
    if (file.endsWith('.js')) js += bytes;
    if (file.endsWith('.css')) css += bytes;
  }
  report[source] = { gzipJsBytes: js, gzipCssBytes: css, files: [...files].sort() };
}
const json = JSON.stringify(report, null, 2);
if (process.argv[2] && !process.argv[2].startsWith('--')) writeFileSync(process.argv[2], json);
else if (!process.argv.includes('--check')) console.log(json);
if (process.argv.includes('--check')) {
  // Baselines are measured from the referenced main commit. Small fixed
  // headroom absorbs build variation and makes future growth visible.
  const budgets = JSON.parse(readFileSync(new URL('./performance-budgets.json', import.meta.url), 'utf8'));
  for (const [route, data] of Object.entries(report)) {
    const baseline = budgets.routes[route];
    if (!baseline) {
      console.error('Missing bundle baseline: ' + route);
      process.exitCode = 1;
      continue;
    }
    const jsBudget = baseline[0] + budgets.jsHeadroomBytes;
    const cssBudget = baseline[1] + budgets.cssHeadroomBytes;
    if (data.gzipJsBytes > jsBudget || data.gzipCssBytes > cssBudget) {
      console.error(`Bundle budget exceeded: ${route} (JS ${data.gzipJsBytes}/${jsBudget} B, CSS ${data.gzipCssBytes}/${cssBudget} B)`);
      process.exitCode = 1;
    }
  }
  for (const route of Object.keys(budgets.routes)) {
    if (!report[route]) {
      console.error('Remove obsolete bundle baseline: ' + route);
      process.exitCode = 1;
    }
  }
  if (!process.exitCode) console.log('Bundle budgets passed for ' + Object.keys(report).length + ' routes.');
}

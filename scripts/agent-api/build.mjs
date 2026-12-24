import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { buildFeeds } from './feeds.mjs';

for (const [name, feed] of Object.entries(buildFeeds())) {
  const target = new URL(`../../docs/api/v1/${name}.json`, import.meta.url);
  const content = JSON.stringify(feed, null, 2) + '\n';
  if (existsSync(target) && readFileSync(target, 'utf8') === content) continue;
  if (process.argv.includes('--check')) {
    console.error(`Out of date: ${name}.json`);
    process.exitCode = 1;
  } else {
    writeFileSync(target, content);
    console.log(`Updated ${name}.json (${feed[name].length} rows)`);
  }
}

#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUDGET_KB = 150;
const assetDir = 'dist/client/assets';

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

let files;
try {
  files = walk(assetDir).filter((file) => file.endsWith('.js'));
} catch {
  console.error(`Budget check: no build output at ${assetDir}. Run vite build first.`);
  process.exit(1);
}

let total = 0;
for (const file of files) {
  total += gzipSync(readFileSync(file)).length;
}

const kb = total / 1024;
console.log(
  `Budget check: ${files.length} script files, ${kb.toFixed(1)} kB gzipped (budget ${BUDGET_KB} kB).`,
);

if (kb > BUDGET_KB) {
  console.error(`Budget exceeded by ${(kb - BUDGET_KB).toFixed(1)} kB.`);
  process.exit(1);
}

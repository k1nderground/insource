import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
let template = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
for (const placeholder of new Set(template.match(/CHANGE_ME_[A-Za-z0-9_]+/g)))
  template = template.replaceAll(placeholder, randomBytes(32).toString('hex'));
await writeFile(new URL('../.env', import.meta.url), template, { flag: 'wx', mode: 0o600 });
console.log('Created .env with random local credentials');

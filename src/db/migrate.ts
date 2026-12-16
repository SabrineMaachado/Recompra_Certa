import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { pool } from './pool.js';

export async function migrate() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Em dist/ o .sql não é copiado pelo tsc: procura em src/ também.
  const candidates = [path.join(here, 'schema.sql'), path.join(here, '../../src/db/schema.sql')];
  for (const file of candidates) {
    try {
      await pool.query(readFileSync(file, 'utf8'));
      return;
    } catch (err: any) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  throw new Error('schema.sql não encontrado');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate()
    .then(() => { console.log('Migração aplicada.'); return pool.end(); })
    .catch((err) => { console.error(err); process.exit(1); });
}

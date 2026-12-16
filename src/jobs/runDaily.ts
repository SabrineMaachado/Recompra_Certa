import { runDaily } from './daily.js';
import { pool } from '../db/pool.js';

runDaily()
  .then((r) => { console.log(`Rodada concluída para ${r.length} loja(s).`); return pool.end(); })
  .catch((err) => { console.error(err); process.exit(1); });

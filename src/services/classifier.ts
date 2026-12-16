import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod/v4';
import { config } from '../config.js';
import { query } from '../db/pool.js';

/**
 * A IA só sugere QUAIS produtos são de recompra, a partir de nome e categoria.
 * Nenhum dado de cliente é enviado. Sem credencial da Anthropic, usa heurística por palavras-chave.
 */

const KEYWORDS = [
  'racao', 'petisco', 'snack', 'sache', 'areia', 'tapete higienico', 'antipulga', 'vermifugo', 'bifinho',
  'shampoo', 'condicionador', 'sabonete', 'hidratante', 'creme', 'protetor solar', 'desodorante', 'serum',
  'mascara capilar', 'oleo', 'tonico', 'demaquilante', 'escova dental', 'creme dental', 'pasta de dente', 'fio dental',
  'absorvente', 'fralda', 'lenco umedecido', 'cafe', 'cha ', 'capsula', 'suplemento', 'whey', 'creatina', 'vitamina',
  'colageno', 'proteina', 'refil', 'filtro', 'lente de contato', 'detergente', 'sabao', 'amaciante', 'adubo', 'fertilizante',
  'erva mate', 'granola', 'tempero', 'leite', 'papinha',
];

const strip = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function heuristicIsRecurring(name: string, categories: string[]): { recurring: boolean; reason: string } {
  const text = ` ${strip([name, ...categories].join(' '))} `;
  const hit = KEYWORDS.find((k) => text.includes(k));
  return hit
    ? { recurring: true, reason: `Contém "${hit.trim()}": item de consumo com reposição periódica.` }
    : { recurring: false, reason: 'Sem indício de consumo recorrente no nome/categoria.' };
}

const ResultSchema = z.object({
  items: z.array(z.object({ id: z.number(), recurring: z.boolean(), reason: z.string() })),
});

const SYSTEM = `Você classifica produtos de lojas virtuais brasileiras.
"Recompra" = item consumível que o mesmo cliente compra de novo em intervalos regulares (ex.: ração, petisco, areia de gato, cosméticos, shampoo, café, suplementos, fraldas, refis).
Não é recompra: bens duráveis ou compra única (roupas, acessórios, brinquedos, eletrônicos, móveis, decoração, presentes), mesmo que sejam baratos.
Para cada produto, responda recurring true/false e um motivo curto em português (até 15 palavras).`;

let client: Anthropic | null = null;
function anthropic(): Anthropic | null {
  if (!config.classifier.enabled) return null;
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) return null;
  client ??= new Anthropic();
  return client;
}

type ProductInput = { id: number; name: string; categories: string[] };

async function classifyWithClaude(api: Anthropic, batch: ProductInput[]) {
  const response = await api.messages.parse({
    model: config.classifier.model,
    max_tokens: 16000,
    output_config: { effort: 'low', format: zodOutputFormat(ResultSchema) },
    system: SYSTEM,
    messages: [{
      role: 'user',
      content: 'Classifique estes produtos (JSON):\n' + JSON.stringify(batch.map((p) => ({ id: p.id, nome: p.name, categorias: p.categories }))),
    }],
  });
  if (response.stop_reason !== 'end_turn' || !response.parsed_output) return null;
  return response.parsed_output.items;
}

/** Classifica produtos ainda não classificados (ou todos, com force). */
export async function classifyProducts(storeId: number, force = false): Promise<{ classified: number; source: string }> {
  const { rows } = await query<ProductInput>(
    `SELECT id, name, categories FROM products WHERE store_id=$1 ${force ? '' : 'AND classified_at IS NULL'} ORDER BY id`,
    [storeId],
  );
  if (rows.length === 0) return { classified: 0, source: 'none' };

  const api = anthropic();
  let source = 'heuristic';
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100);
    let results: Array<{ id: number; recurring: boolean; reason: string }> | null = null;
    if (api) {
      try {
        results = await classifyWithClaude(api, batch);
        if (results) source = 'claude';
      } catch (err) {
        if (err instanceof Anthropic.APIError) console.error(`[classifier] Claude API ${err.status}: ${err.message}; usando heurística`);
        else throw err;
      }
    }
    const byId = new Map((results ?? []).map((r) => [r.id, r]));
    for (const p of batch) {
      const r = byId.get(p.id);
      const final = r ? { recurring: r.recurring, reason: r.reason, src: 'claude' } : { ...heuristicIsRecurring(p.name, p.categories), src: 'heuristic' };
      await query(
        'UPDATE products SET ai_suggested=$3, ai_reason=$4, ai_source=$5, classified_at=now() WHERE store_id=$1 AND id=$2',
        [storeId, p.id, final.recurring, final.reason, final.src],
      );
    }
  }
  return { classified: rows.length, source };
}

import { TEMPLATE_BODY } from '../config.js';

export function firstName(full: string | null | undefined): string {
  const n = (full ?? '').trim().split(/\s+/)[0];
  return n ? n.charAt(0).toUpperCase() + n.slice(1).toLowerCase() : 'tudo bem';
}

export function splitName(full: string | null | undefined): { first: string; last: string } {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: 'Cliente', last: '-' };
  return { first: parts[0], last: parts.slice(1).join(' ') || '-' };
}

export function productLabel(names: string[]): string {
  if (names.length === 0) return 'pedido';
  if (names.length === 1) return names[0];
  return `${names[0]} e mais ${names.length - 1} ${names.length - 1 === 1 ? 'item' : 'itens'}`;
}

/** Parâmetros do corpo do modelo, na ordem {{1}} nome, {{2}} produto, {{3}} link. */
export function templateParams(customerName: string | null, productNames: string[], link: string): string[] {
  return [firstName(customerName), productLabel(productNames), link];
}

export function renderPreview(params: string[], body = TEMPLATE_BODY): string {
  return body.replace(/\{\{(\d+)\}\}/g, (_, i) => params[Number(i) - 1] ?? '');
}

/** Detecta pedido de descadastro: SAIR, sair., "Sair!", PARAR, STOP, CANCELAR. */
export function isOptOut(text: string | null | undefined): boolean {
  if (!text) return false;
  const t = text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z ]/g, '').trim().toUpperCase();
  return ['SAIR', 'PARAR', 'STOP', 'CANCELAR', 'DESCADASTRAR'].includes(t);
}

/** Normaliza telefone para E.164 sem "+" (formato aceito pela Cloud API). Foco em BR. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const hadPlus = raw.trim().startsWith('+');
  let d = raw.replace(/\D/g, '');
  if (!d) return null;
  if (hadPlus) return d.length >= 10 && d.length <= 15 ? d : null;
  d = d.replace(/^0+/, '');                       // 0 de discagem / operadora
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) return d;
  if (d.length === 10 || d.length === 11) return '55' + d; // DDD + número
  return null;
}

/**
 * O wa_id de números BR antigos pode vir sem o 9º dígito (55 DD 8 dígitos).
 * Retorna as duas formas para casar com o telefone cadastrado na loja.
 */
export function brPhoneVariants(phone: string | null): string[] {
  if (!phone) return [];
  const out = new Set([phone]);
  if (phone.startsWith('55') && phone.length === 13 && phone[4] === '9') out.add(phone.slice(0, 4) + phone.slice(5));
  if (phone.startsWith('55') && phone.length === 12) out.add(phone.slice(0, 4) + '9' + phone.slice(4));
  return [...out];
}

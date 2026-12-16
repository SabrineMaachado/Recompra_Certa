import { config } from '../config.js';

export class WhatsAppError extends Error {
  constructor(public status: number, public body: string) { super(`WhatsApp ${status}: ${body.slice(0, 300)}`); }
}

export interface WaCredentials { phoneNumberId: string; businessAccountId: string; accessToken: string; }

function graphUrl(path: string) {
  return `${config.whatsapp.graphBase}/${config.whatsapp.graphVersion}/${path}`;
}

async function graph<T>(method: string, path: string, token: string, body?: unknown): Promise<T> {
  const res = await fetch(graphUrl(path), {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new WhatsAppError(res.status, text);
  return JSON.parse(text) as T;
}

/** Envia o modelo aprovado (conversa iniciada pela loja: tem custo da Meta). */
export async function sendTemplate(creds: WaCredentials, to: string, templateName: string, lang: string, bodyParams: string[]) {
  const data = await graph<{ messages?: Array<{ id: string }> }>('POST', `${creds.phoneNumberId}/messages`, creds.accessToken, {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template: {
      name: templateName,
      language: { code: lang },
      components: [{ type: 'body', parameters: bodyParams.map((text) => ({ type: 'text', text })) }],
    },
  });
  const id = data.messages?.[0]?.id;
  if (!id) throw new WhatsAppError(200, 'Resposta sem id de mensagem');
  return id;
}

/** Texto livre: só dentro da janela de 24h aberta pelo cliente (usado para confirmar o SAIR). */
export async function sendText(creds: WaCredentials, to: string, text: string) {
  return graph('POST', `${creds.phoneNumberId}/messages`, creds.accessToken, {
    messaging_product: 'whatsapp', to, type: 'text', text: { body: text },
  });
}

/** Situação de aprovação do modelo na conta WhatsApp Business (WABA). */
export async function getTemplateStatus(creds: WaCredentials, templateName: string, lang: string): Promise<string> {
  const data = await graph<{ data: Array<{ name: string; status: string; language: string }> }>(
    'GET', `${creds.businessAccountId}/message_templates?name=${encodeURIComponent(templateName)}&fields=name,status,language`, creds.accessToken,
  );
  const match = data.data.find((t) => t.name === templateName && t.language === lang) ?? data.data.find((t) => t.name === templateName);
  return match?.status ?? 'NOT_FOUND';
}

/** Número exibido, para confirmar que as credenciais batem. */
export async function getPhoneNumber(creds: WaCredentials): Promise<string | null> {
  const data = await graph<{ display_phone_number?: string }>('GET', `${creds.phoneNumberId}?fields=display_phone_number`, creds.accessToken);
  return data.display_phone_number ?? null;
}

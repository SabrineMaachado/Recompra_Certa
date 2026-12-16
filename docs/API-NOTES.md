# Notas da API Nuvemshop: o que foi conferido

Conferência feita em 16/12/2026. Os sites `nuvemshop.dev` e `tiendanube.github.io` estavam bloqueados pela rede do ambiente de desenvolvimento. Por isso, a conferência usou estas fontes:

1. **`@tiendanube/cli` 3.1.0** (pacote oficial da Nuvemshop no npm, publicado em 02/12/2026). Fonte primária para a URL base, a versão da API, os headers e o rate limit.
2. **Índice da documentação oficial** (escopos, endpoints e webhooks), extraído de `nuvemshop.dev/en-US/api/...` em 05/11/2026 e empacotado em `@commenteme/tiendanube-mcp` 0.1.0.
3. **Descrições do servidor MCP oficial da Nuvemshop** (campos de cliente, como `accepts_marketing`).
4. SDKs da comunidade publicados em 2026 (`@liderautomacao/sdk-nuvemshop-api`, `n8n-nodes-nuvemshop`), usados só para confirmar campos.

**Antes de publicar o app, releia `https://nuvemshop.dev/apps/getting-started`** e as páginas de Draft Order e Webhook. Os pontos que pedem nova conferência estão marcados com ⚠️.

## Confirmado

| Item | Valor usado no código | Fonte |
|---|---|---|
| URL base | `https://api.nuvemshop.com.br/2025-03/{store_id}` | CLI oficial (`PUBLIC_API_VERSION = "2025-03"`) |
| Autenticação | header `Authentication: bearer <token>` | CLI oficial |
| User-Agent | obrigatório em toda chamada: `Nome do App (contato)` | CLI oficial e docs |
| Rate limit | balde de 40, escoa 2 req/s; headers `x-rate-limit-limit`, `x-rate-limit-remaining`, `x-rate-limit-reset` (ms até esvaziar); 429 → esperar | CLI oficial |
| OAuth | autorizar em `https://www.nuvemshop.com.br/apps/{app_id}/authorize`; trocar o code em `POST https://www.tiendanube.com/apps/authorize/token` com `client_id`, `client_secret`, `grant_type=authorization_code`, `code` | docs |
| Token | resposta com `access_token`, `token_type`, `scope`, `user_id` (= store_id). Não expira; um novo token para a mesma loja invalida o anterior | docs |
| Paginação | `page` + `per_page` (até 200) e header `Link` com `rel="next"` | docs e SDKs |
| Draft Order | `POST /draft_orders` com `contact_name`, `contact_lastname`, `contact_email`, `payment_status` (`unpaid`/`pending_confirmation`/`paid`), `products[{variant_id, quantity}]`; opcional `contact_phone`. Também existem `GET /draft_orders/{id}`, `POST /draft_orders/{id}/confirm` e `DELETE` | docs |
| Webhooks | `POST /webhooks` com `{event, url}`; assinatura `x-linkedstore-hmac-sha256` = HMAC-SHA256 do corpo bruto com o client secret | docs |
| Eventos usados | `order/created`, `order/paid`, `order/cancelled`, `customer/updated`, `app/uninstalled` | docs |
| Cliente | `accepts_marketing`, `phone`, `billing_phone`, `email`, `name` | MCP oficial |

## Diferenças em relação ao resumo técnico

1. **Escopo de Draft Orders.** O resumo previa `write_orders`, mas a página oficial de autenticação lista `read_draft_orders`/`write_draft_orders` como escopos próprios. O app pede **`read_orders`, `read_customers`, `read_products` e `write_draft_orders`**, e `write_orders` não é necessário. Se a lojista instalar com escopos faltando, o painel avisa e pede reinstalação.
2. **Nomes dos webhooks LGPD.** A documentação de nov/2026 usa **`app/store_redact`**, **`customer/redact`** e **`customers/data_request`**, e não `store/redact` / `customers/redact`. Esses três são configurados no **Portal de Parceiros**, não via API. O app aceita os dois jeitos de escrever e expõe uma URL para cada um:
   - `POST /webhooks/privacy/store-redact`
   - `POST /webhooks/privacy/customers-redact`
   - `POST /webhooks/privacy/customers-data-request`
3. **Importação de clientes.** O app usa `GET /customers` paginado (200 por página) em vez de um `GET /customers/{id}` por cliente, o que gasta bem menos do rate limit. O `GET /customers/{id}` fica para o webhook `customer/updated`.

## ⚠️ Conferir antes de publicar

- **`checkout_url` na resposta do `POST /draft_orders`.** O código exige esse campo e, se ele não vier, marca o lembrete como falho e apaga o rascunho. Se o nome do campo for outro, ajuste em `src/services/reminders.ts`.
- **Como saber se o Draft Order virou pedido.** O job diário lê `order_id` em `GET /draft_orders/{id}` (leitura defensiva). A conversão principal não depende disso: vem do webhook `order/paid`, pela atribuição cliente + produto em até 10 dias.
- **`status=any` no `GET /orders`.** Foi usado para trazer pedidos abertos, fechados e cancelados. Confirme que esse ainda é o valor aceito.
- **Codificação do HMAC.** As fontes divergem entre hex e base64, e o código aceita os dois.
- **Header de autenticação.** A CLI oficial usa `Authentication: bearer`. Uma fonte secundária cita `Authorization: Bearer`. Se a API recusar, troque em `src/nuvemshop/client.ts`.

## WhatsApp (Meta)

Não foi possível conferir na documentação da Meta (rede bloqueada). Foram usados os formatos estáveis da Cloud API:
- envio: `POST /{phone_number_id}/messages` com `type: "template"` e parâmetros de corpo;
- situação do modelo: `GET /{waba_id}/message_templates?name=...`;
- webhook: verificação `GET` com `hub.challenge` e assinatura `X-Hub-Signature-256`.

A versão da Graph API fica em `WHATSAPP_GRAPH_VERSION` (padrão `v23.0`). Atualize para a versão vigente.

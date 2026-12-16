# Recompra Certa

App parceiro da Nuvemshop que descobre de quanto em quanto tempo cada cliente recompra cada produto. Perto da data, manda no WhatsApp um carrinho pronto (Draft Order) com link de checkout para pagar com Pix. Funciona como uma assinatura sem cartão e sem compromisso.

> Escopos, campos e endpoints foram conferidos com fontes oficiais em dez/2026. Veja **[docs/API-NOTES.md](docs/API-NOTES.md)** para as fontes, as diferenças em relação ao resumo técnico (escopo `write_draft_orders`, nomes dos webhooks LGPD) e o que ainda precisa ser conferido antes de publicar.

## Stack

Node 20+ / TypeScript, Express, Postgres, `node-cron` (rodada diária às 10h, horário de Brasília), WhatsApp Business Cloud API e Claude (opcional) para sugerir produtos de recompra. O painel é HTML e JS puro, servido pelo próprio app.

## Ver o app funcionando (modo demonstração)

Dá para ver o fluxo inteiro sem credenciais da Nuvemshop nem da Meta. O demo sobe o app com uma Nuvemshop e uma Meta simuladas e uma loja fictícia ("Pet Shop Demo": 22 clientes e cerca de 110 pedidos em 12 meses). Nada sai para a internet.

Você precisa de Node 20+ e Docker:

```bash
git clone https://github.com/SabrineMaachado/Recompra_Certa.git
cd Recompra_Certa
docker compose up -d      # Postgres
npm install
npm run demo
```

Depois:
1. Abra http://localhost:3000/auth/callback?code=demo. Isso simula a instalação do app e importa a loja.
2. Em **2. Produtos**, clique em **Ligar todos os sugeridos**.
3. Em **1. WhatsApp**, preencha `1234567890`, `9876543210` e `token-de-demonstracao-123`, clique em **Salvar e verificar** e ligue o envio.
4. Em **4. Fila**, clique em **Rodar envio agora**.
5. Abra o **celular simulado** em http://localhost:4002 para ver as mensagens. Toque no link, clique em **Pagar com Pix** e veja a venda em **5. Resultados**. Para testar o descadastro, toque em **Responder "SAIR"**.

O demo usa o banco `recompra_demo` e o recria a cada execução. As capturas de tela estão em `docs/demo/`.

## Como rodar (com credenciais reais)

```bash
docker compose up -d          # Postgres local (ou use o seu)
cp .env.example .env          # preencha as variáveis
npm install
npm run migrate
npm run dev                   # http://localhost:3000
```

No Portal de Parceiros da Nuvemshop, configure:
- **URL de redirecionamento:** `{APP_URL}/auth/callback`
- **URL do app:** `{APP_URL}/auth/install`
- **Escopos:** `read_orders`, `read_customers`, `read_products`, `write_draft_orders`
- **Webhooks de privacidade (obrigatórios):**
  - `{APP_URL}/webhooks/privacy/store-redact`
  - `{APP_URL}/webhooks/privacy/customers-redact`
  - `{APP_URL}/webhooks/privacy/customers-data-request`

No app da Meta (WhatsApp), configure o webhook em `{APP_URL}/webhooks/whatsapp`, com o mesmo `META_WEBHOOK_VERIFY_TOKEN`, e assine o campo `messages`.

### Modelo de mensagem (cadastrar na Meta)

Nome `recompra_lembrete`, categoria **Marketing**, idioma `pt_BR`:

```
Oi, {{1}}! Pelo seu histórico, seu {{2}} deve estar acabando. Deixamos o carrinho pronto pra você, é só pagar com Pix: {{3}} Responda SAIR para não receber mais lembretes.
```

`{{1}}` é o primeiro nome, `{{2}}` o produto ("Ração X e mais 1 item") e `{{3}}` o `checkout_url` do Draft Order.

## Como funciona

1. **Instalação (OAuth2):** o token da loja é salvo cifrado (AES-256-GCM) e não expira. Em seguida, o app registra os webhooks de negócio e dispara a importação.
2. **Importação:** produtos, clientes e 12 meses de pedidos, paginados. Toda chamada passa por um balde furado por loja (40 de capacidade, 2 req/s), sincronizado com os headers `x-rate-limit-*` e com nova tentativa em caso de 429.
3. **Intervalos:** o app calcula a mediana dos intervalos do próprio cliente para cada produto. Compras no mesmo dia contam como uma, e intervalos menores que 3 ou maiores que 365 dias são descartados. Se o cliente não tem histórico, vale o ajuste manual da lojista; sem ajuste, vale a mediana do produto na loja. Só contam pedidos pagos ou autorizados e não cancelados.
4. **IA:** a IA só sugere *quais* produtos são de recompra, olhando nome e categoria. Nenhum dado de cliente é enviado. Sem chave da Anthropic, o app usa uma heurística por palavras-chave. A lojista liga ou desliga cada produto.
5. **Rodada diária:** separa os ciclos com data prevista em até 3 dias e aplica as regras:
   - só quem tem `accepts_marketing` (LGPD);
   - não respondeu SAIR e não foi pausado;
   - tem telefone e e-mail;
   - no máximo 1 lembrete por semana;
   - um lembrete por ciclo;
   - dentro do limite mensal do plano.

   Os itens do mesmo cliente vão num único carrinho. A variante é a mesma da última compra e precisa ter estoque. O app cria o Draft Order (`payment_status: unpaid`) e envia o modelo com o `checkout_url`. Se o envio falhar, o rascunho é apagado.
6. **Conversão:** `order/paid` busca o pedido, recalcula o ciclo e marca como pago o lembrete do mesmo cliente com produto lembrado, enviado até 10 dias antes. `order/cancelled` desfaz a marcação.
7. **SAIR:** a resposta do cliente chega pelo webhook da Meta. O app desliga o cliente (casando o número com e sem o 9º dígito) e confirma por texto.
8. **LGPD:** `store_redact` apaga tudo da loja, `customer/redact` apaga o cliente e os pedidos dele, e `customers/data_request` gera uma exportação que fica em `/api/privacy-requests`.

## Telas

1. **WhatsApp:** IDs do número e da WABA, token, situação do modelo na Meta e chave liga/desliga do envio.
2. **Produtos:** sugestões da IA com o intervalo médio na loja, quantos clientes recompram, liga/desliga e ajuste de dias.
3. **Mensagem:** texto do modelo fixo, variáveis e prévia.
4. **Fila:** lembretes dos próximos 7 dias, com o motivo de bloqueio e a opção de pausar o cliente.
5. **Resultados:** enviados, pagos, conversão e faturamento recuperado.
6. **Plano e uso:** mensagens no mês e custo estimado da Meta, já embutido no preço.

## Testes

```bash
npm test                                              # unitários
TEST_DATABASE_URL=postgres://rc:rc@localhost:5432/recompra_test npm test   # + ponta a ponta
```

O teste ponta a ponta sobe servidores falsos da Nuvemshop e da Meta e percorre o fluxo inteiro com Postgres real. Ele **apaga o schema `public`** do banco informado, então use um banco só de teste. O fluxo coberto:

- OAuth;
- importação paginada;
- intervalos;
- sugestão de produtos;
- conexão do WhatsApp;
- fila;
- Draft Order e envio;
- bloqueio por falta de aceite;
- webhook com HMAC;
- conversão e cancelamento;
- SAIR;
- pausa;
- os três webhooks LGPD.

## Fora do MVP

Desconto automático, e-mail, testes A/B de texto, edição do texto do modelo pelo painel (cada texto novo exige aprovação da Meta), Embedded Signup da Meta (hoje a lojista cola os IDs e o token), cobrança pela API de billing da Nuvemshop e painel embutido no admin via Nexo.

## Custos

Cada conversa de marketing iniciada pela loja tem custo da Meta. O valor estimado por mensagem (`META_COST_PER_MESSAGE_BRL`) aparece no painel e precisa estar embutido no preço dos planos (`src/config.ts`). Ao atingir o limite do plano, os envios param até o mês seguinte.

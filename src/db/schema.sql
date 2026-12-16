-- Recompra Certa: esquema do MVP

CREATE TABLE IF NOT EXISTS stores (
  id                     BIGINT PRIMARY KEY,            -- store_id (user_id da resposta OAuth)
  access_token_enc       TEXT,                          -- token Nuvemshop cifrado (não expira)
  scope                  TEXT,
  installed_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  uninstalled_at         TIMESTAMPTZ,
  import_status          TEXT NOT NULL DEFAULT 'pending', -- pending|running|done|error
  import_progress        TEXT,
  import_error           TEXT,
  imported_at            TIMESTAMPTZ,
  wa_phone_number_id     TEXT UNIQUE,
  wa_business_account_id TEXT,
  wa_token_enc           TEXT,
  wa_display_phone       TEXT,
  wa_template_name       TEXT,
  wa_template_lang       TEXT,
  wa_template_status     TEXT,                          -- APPROVED|PENDING|REJECTED|NOT_FOUND
  wa_template_checked_at TIMESTAMPTZ,
  sending_enabled        BOOLEAN NOT NULL DEFAULT false,
  plan                   TEXT NOT NULL DEFAULT 'starter'
);

CREATE TABLE IF NOT EXISTS customers (
  store_id          BIGINT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  id                BIGINT NOT NULL,
  name              TEXT,
  email             TEXT,
  phone             TEXT,                               -- só dígitos, E.164 sem "+"
  accepts_marketing BOOLEAN NOT NULL DEFAULT false,
  opted_out_at      TIMESTAMPTZ,                        -- respondeu SAIR
  paused            BOOLEAN NOT NULL DEFAULT false,      -- pausado pela lojista
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);
CREATE INDEX IF NOT EXISTS customers_phone_idx ON customers (store_id, phone);

CREATE TABLE IF NOT EXISTS products (
  store_id               BIGINT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  id                     BIGINT NOT NULL,
  name                   TEXT NOT NULL,
  categories             TEXT[] NOT NULL DEFAULT '{}',
  ai_suggested           BOOLEAN,
  ai_reason              TEXT,
  ai_source              TEXT,                          -- claude|heuristic
  classified_at          TIMESTAMPTZ,
  enabled                BOOLEAN NOT NULL DEFAULT false,
  interval_override_days INT,
  store_median_days      NUMERIC,
  repeat_buyers          INT NOT NULL DEFAULT 0,
  buyers                 INT NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS orders (
  store_id       BIGINT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  id             BIGINT NOT NULL,
  number         BIGINT,
  customer_id    BIGINT,
  created_at     TIMESTAMPTZ NOT NULL,
  paid_at        TIMESTAMPTZ,
  payment_status TEXT,
  status         TEXT,
  total          NUMERIC,
  PRIMARY KEY (store_id, id)
);
CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders (store_id, customer_id);

CREATE TABLE IF NOT EXISTS order_items (
  store_id   BIGINT NOT NULL,
  order_id   BIGINT NOT NULL,
  line       INT NOT NULL,
  product_id BIGINT,
  variant_id BIGINT,
  quantity   INT NOT NULL DEFAULT 1,
  price      NUMERIC,
  name       TEXT,
  PRIMARY KEY (store_id, order_id, line),
  FOREIGN KEY (store_id, order_id) REFERENCES orders(store_id, id) ON DELETE CASCADE
);

-- Ciclo de recompra por cliente x produto (recalculado a partir dos pedidos)
CREATE TABLE IF NOT EXISTS cycles (
  store_id         BIGINT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  customer_id      BIGINT NOT NULL,
  product_id       BIGINT NOT NULL,
  last_variant_id  BIGINT,
  last_quantity    INT,
  last_purchase_at TIMESTAMPTZ NOT NULL,
  purchase_count   INT NOT NULL,
  interval_days    NUMERIC,
  interval_source  TEXT,                                -- customer|override|product
  next_due_at      TIMESTAMPTZ,
  PRIMARY KEY (store_id, customer_id, product_id)
);
CREATE INDEX IF NOT EXISTS cycles_due_idx ON cycles (store_id, next_due_at);

CREATE TABLE IF NOT EXISTS reminders (
  id                 BIGSERIAL PRIMARY KEY,
  store_id           BIGINT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  customer_id        BIGINT NOT NULL,
  items              JSONB NOT NULL,                    -- [{product_id, variant_id, quantity, name, price}]
  due_at             TIMESTAMPTZ,
  status             TEXT NOT NULL DEFAULT 'pending',   -- pending|sent|failed|skipped|converted
  skip_reason        TEXT,
  error              TEXT,
  draft_order_id     BIGINT,
  checkout_url       TEXT,
  wa_message_id      TEXT,
  wa_status          TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at            TIMESTAMPTZ,
  converted_order_id BIGINT,
  converted_at       TIMESTAMPTZ,
  revenue            NUMERIC
);
CREATE INDEX IF NOT EXISTS reminders_store_idx ON reminders (store_id, status, sent_at);
CREATE INDEX IF NOT EXISTS reminders_customer_idx ON reminders (store_id, customer_id, sent_at);
CREATE INDEX IF NOT EXISTS reminders_wa_idx ON reminders (wa_message_id);

-- Garante um único lembrete por ciclo (cliente x produto x última compra)
CREATE TABLE IF NOT EXISTS reminder_cycles (
  reminder_id      BIGINT NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
  store_id         BIGINT NOT NULL,
  customer_id      BIGINT NOT NULL,
  product_id       BIGINT NOT NULL,
  cycle_purchase_at TIMESTAMPTZ NOT NULL,
  UNIQUE (store_id, customer_id, product_id, cycle_purchase_at)
);

CREATE TABLE IF NOT EXISTS webhook_log (
  id          BIGSERIAL PRIMARY KEY,
  store_id    BIGINT,
  source      TEXT NOT NULL,                            -- nuvemshop|whatsapp
  event       TEXT,
  resource_id TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  error       TEXT
);

-- Pedidos LGPD (data_request guarda a exportação para a lojista atender o titular)
CREATE TABLE IF NOT EXISTS privacy_requests (
  id          BIGSERIAL PRIMARY KEY,
  store_id    BIGINT NOT NULL,
  event       TEXT NOT NULL,
  payload     JSONB NOT NULL,
  export      JSONB,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

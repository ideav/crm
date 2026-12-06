-- Широкая таблица «банковская транзакция»: 56 полей + номер.
-- 12 NUMERIC, 4 DATE + 4 TIMESTAMPTZ, 4 BOOLEAN, 24 строки-кода, 8 ссылок (bigint, номер объекта-справочника).
-- Индексы: btree на каждую колонку; для строк — lower(col) text_pattern_ops
-- (поиск без учёта регистра: равенство и префикс — так же, как у ядра).
-- Без индексов (быстрая загрузка): psql -v skip_indexes=1 -f wide.sql, затем psql -f wide.sql.

CREATE TABLE IF NOT EXISTS public.tx_wide (
  id        bigint PRIMARY KEY,   -- номер объекта (совпадает с id объекта в q)
  tx_no     text NOT NULL,        -- «имя» объекта-транзакции (значение самого объекта в q)
  amount            numeric(18,2),
  fee               numeric(18,2),
  fx_rate           numeric(18,6),
  balance_after     numeric(18,2),
  orig_amount       numeric(18,2),
  tax               numeric(18,2),
  cashback          numeric(18,2),
  limit_used        numeric(18,2),
  discount          numeric(18,2),
  interest          numeric(18,4),
  risk_score        numeric(18,4),
  exchange_amount   numeric(18,2),
  txn_date          date,
  value_date        date,
  booking_date      date,
  expiry_date       date,
  created_at        timestamptz,
  authorized_at     timestamptz,
  settled_at        timestamptz,
  updated_at        timestamptz,
  is_international  boolean,
  is_contactless    boolean,
  is_recurring      boolean,
  is_suspect        boolean,
  s_tag             text,
  s_card_brand      text,
  s_status          text,
  s_currency        text,
  s_network         text,
  s_channel         text,
  s_pos_mode        text,
  s_txn_type        text,
  s_category        text,
  s_decline_code    text,
  s_product_code    text,
  s_country         text,
  s_mcc             text,
  s_bank_code       text,
  s_city            text,
  s_card_bin        text,
  s_terminal_id     text,
  s_ip_bucket       text,
  s_batch_no        text,
  s_device_id       text,
  s_auth_code       text,
  s_rrn             text,
  s_arn             text,
  s_ext_ref         text,
  r_product         bigint,
  r_region          bigint,
  r_branch          bigint,
  r_device          bigint,
  r_merchant        bigint,
  r_counterparty    bigint,
  r_customer        bigint,
  r_account         bigint
);

\if :{?skip_indexes}
\else
CREATE INDEX IF NOT EXISTS tx_wide_tx_no_idx ON public.tx_wide (tx_no);
CREATE INDEX IF NOT EXISTS tx_wide_amount_idx ON public.tx_wide (amount);
CREATE INDEX IF NOT EXISTS tx_wide_fee_idx ON public.tx_wide (fee);
CREATE INDEX IF NOT EXISTS tx_wide_fx_rate_idx ON public.tx_wide (fx_rate);
CREATE INDEX IF NOT EXISTS tx_wide_balance_after_idx ON public.tx_wide (balance_after);
CREATE INDEX IF NOT EXISTS tx_wide_orig_amount_idx ON public.tx_wide (orig_amount);
CREATE INDEX IF NOT EXISTS tx_wide_tax_idx ON public.tx_wide (tax);
CREATE INDEX IF NOT EXISTS tx_wide_cashback_idx ON public.tx_wide (cashback);
CREATE INDEX IF NOT EXISTS tx_wide_limit_used_idx ON public.tx_wide (limit_used);
CREATE INDEX IF NOT EXISTS tx_wide_discount_idx ON public.tx_wide (discount);
CREATE INDEX IF NOT EXISTS tx_wide_interest_idx ON public.tx_wide (interest);
CREATE INDEX IF NOT EXISTS tx_wide_risk_score_idx ON public.tx_wide (risk_score);
CREATE INDEX IF NOT EXISTS tx_wide_exchange_amount_idx ON public.tx_wide (exchange_amount);
CREATE INDEX IF NOT EXISTS tx_wide_txn_date_idx ON public.tx_wide (txn_date);
CREATE INDEX IF NOT EXISTS tx_wide_value_date_idx ON public.tx_wide (value_date);
CREATE INDEX IF NOT EXISTS tx_wide_booking_date_idx ON public.tx_wide (booking_date);
CREATE INDEX IF NOT EXISTS tx_wide_expiry_date_idx ON public.tx_wide (expiry_date);
CREATE INDEX IF NOT EXISTS tx_wide_created_at_idx ON public.tx_wide (created_at);
CREATE INDEX IF NOT EXISTS tx_wide_authorized_at_idx ON public.tx_wide (authorized_at);
CREATE INDEX IF NOT EXISTS tx_wide_settled_at_idx ON public.tx_wide (settled_at);
CREATE INDEX IF NOT EXISTS tx_wide_updated_at_idx ON public.tx_wide (updated_at);
CREATE INDEX IF NOT EXISTS tx_wide_is_international_idx ON public.tx_wide (is_international);
CREATE INDEX IF NOT EXISTS tx_wide_is_contactless_idx ON public.tx_wide (is_contactless);
CREATE INDEX IF NOT EXISTS tx_wide_is_recurring_idx ON public.tx_wide (is_recurring);
CREATE INDEX IF NOT EXISTS tx_wide_is_suspect_idx ON public.tx_wide (is_suspect);
CREATE INDEX IF NOT EXISTS tx_wide_s_tag_idx ON public.tx_wide (lower(s_tag) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_card_brand_idx ON public.tx_wide (lower(s_card_brand) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_status_idx ON public.tx_wide (lower(s_status) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_currency_idx ON public.tx_wide (lower(s_currency) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_network_idx ON public.tx_wide (lower(s_network) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_channel_idx ON public.tx_wide (lower(s_channel) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_pos_mode_idx ON public.tx_wide (lower(s_pos_mode) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_txn_type_idx ON public.tx_wide (lower(s_txn_type) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_category_idx ON public.tx_wide (lower(s_category) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_decline_code_idx ON public.tx_wide (lower(s_decline_code) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_product_code_idx ON public.tx_wide (lower(s_product_code) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_country_idx ON public.tx_wide (lower(s_country) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_mcc_idx ON public.tx_wide (lower(s_mcc) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_bank_code_idx ON public.tx_wide (lower(s_bank_code) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_city_idx ON public.tx_wide (lower(s_city) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_card_bin_idx ON public.tx_wide (lower(s_card_bin) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_terminal_id_idx ON public.tx_wide (lower(s_terminal_id) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_ip_bucket_idx ON public.tx_wide (lower(s_ip_bucket) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_batch_no_idx ON public.tx_wide (lower(s_batch_no) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_device_id_idx ON public.tx_wide (lower(s_device_id) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_auth_code_idx ON public.tx_wide (lower(s_auth_code) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_rrn_idx ON public.tx_wide (lower(s_rrn) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_arn_idx ON public.tx_wide (lower(s_arn) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_s_ext_ref_idx ON public.tx_wide (lower(s_ext_ref) text_pattern_ops);
CREATE INDEX IF NOT EXISTS tx_wide_r_product_idx ON public.tx_wide (r_product);
CREATE INDEX IF NOT EXISTS tx_wide_r_region_idx ON public.tx_wide (r_region);
CREATE INDEX IF NOT EXISTS tx_wide_r_branch_idx ON public.tx_wide (r_branch);
CREATE INDEX IF NOT EXISTS tx_wide_r_device_idx ON public.tx_wide (r_device);
CREATE INDEX IF NOT EXISTS tx_wide_r_merchant_idx ON public.tx_wide (r_merchant);
CREATE INDEX IF NOT EXISTS tx_wide_r_counterparty_idx ON public.tx_wide (r_counterparty);
CREATE INDEX IF NOT EXISTS tx_wide_r_customer_idx ON public.tx_wide (r_customer);
CREATE INDEX IF NOT EXISTS tx_wide_r_account_idx ON public.tx_wide (r_account);
\endif

#!/usr/bin/env bash
# Печатает sql/gen.sql по meta/fields.tsv (вызывается при изменении набора полей; результат закоммичен).
set -euo pipefail
cd "$(dirname "$0")/.."
cat <<'HDR'
-- Детерминированный генератор tx_wide: чистый SQL, без внешних источников случайности.
-- Параметры psql: -v n=<число строк> -v seed=<зерно>.
-- Каждое значение — функция (номер строки, номер поля, seed) через hashint8extended: один и тот же
-- seed даёт тот же набор строк на любой машине с этим образом PostgreSQL.
-- Распределения: суммы — логнормальные; мерчанты/контрагенты — степенной закон (ранг = card * u^s);
-- даты — равномерно по 3 годам (2024-2026); кардинальности строк-кодов от 2 до 10^6;
-- заполненность каждого поля ~70 % (иначе NULL), номер и id заполнены всегда.
-- Номера объектов: транзакция = 10^10 + n; объект-справочник поля k = k*10^9 + ранг.

SET TIME ZONE 'UTC';

CREATE OR REPLACE FUNCTION public.bench_u(id bigint, k int, seed bigint) RETURNS float8
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ((hashint8extended(id * 131 + k, seed) & 2147483647)::float8 + 0.5) / 2147483648.0 $$;

-- логнормальное: exp(mu + sigma * z), z — Бокс-Мюллер из двух независимых равномерных
CREATE OR REPLACE FUNCTION public.bench_logn(id bigint, k int, seed bigint, mu float8, sigma float8) RETURNS float8
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT exp(mu + sigma * sqrt(-2 * ln(public.bench_u(id, k, seed))) * cos(2 * pi() * public.bench_u(id, k + 500, seed))) $$;

-- ранг 1..card со степенным уклоном: s = 1 — равномерно, больше s — тяжелее «голова»
CREATE OR REPLACE FUNCTION public.bench_rank(id bigint, k int, seed bigint, card int, s float8) RETURNS int
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT least(card, floor(card * power(public.bench_u(id, k, seed), s))::int + 1) $$;

-- заполнено ли поле (~70 %)
CREATE OR REPLACE FUNCTION public.bench_has(id bigint, k int, seed bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT public.bench_u(id, k + 1000, seed) < 0.7 $$;

TRUNCATE public.tx_wide;

INSERT INTO public.tx_wide
SELECT
  g.id,
  'TX' || lpad((g.id - 10000000000)::text, 10, '0'),
HDR
awk -F'\t' '
BEGIN{
  mu["amount"]=4;sg["amount"]=1.6; mu["fee"]=1.5;sg["fee"]=1.2; mu["fx_rate"]=0;sg["fx_rate"]=1.2;
  mu["balance_after"]=8;sg["balance_after"]=1.5; mu["orig_amount"]=4;sg["orig_amount"]=1.6;
  mu["tax"]=2;sg["tax"]=1.3; mu["cashback"]=1;sg["cashback"]=1.2; mu["limit_used"]=7;sg["limit_used"]=1;
  mu["discount"]=1.5;sg["discount"]=1; mu["exchange_amount"]=4;sg["exchange_amount"]=1.7;
  pf["s_tag"]="Tg";pf["s_card_brand"]="Br";pf["s_status"]="St";pf["s_currency"]="Cur";pf["s_network"]="Net";pf["s_channel"]="Ch";
  pf["s_pos_mode"]="Pos";pf["s_txn_type"]="Tt";pf["s_category"]="Cat";pf["s_decline_code"]="Dc";pf["s_product_code"]="Pr";
  pf["s_country"]="Ct";pf["s_mcc"]="Mcc";pf["s_bank_code"]="Bk";pf["s_city"]="City";pf["s_card_bin"]="Bin";
  pf["s_terminal_id"]="Term";pf["s_ip_bucket"]="Ip";pf["s_batch_no"]="Bat";pf["s_device_id"]="Dev";pf["s_auth_code"]="Au";
  pf["s_rrn"]="Rrn";pf["s_arn"]="Arn";pf["s_ext_ref"]="Ext";
  sk["r_merchant"]=5;sk["r_counterparty"]=4;
  sk["s_city"]=2;sk["s_mcc"]=2;sk["s_country"]=3;
  bool["is_international"]=0.10;bool["is_contactless"]=0.55;bool["is_recurring"]=0.08;bool["is_suspect"]=0.001;
  off["value_date"]=3;off["booking_date"]=3;
  refk=0
}
NR>1{
  k=$1; n=$2; kind=$3; p=$4; e="";
  if(kind=="num"){
    if(n=="interest") v="round((public.bench_u(g.id," k ",:seed) * 20)::numeric, 4)";
    else if(n=="risk_score") v="round((public.bench_u(g.id," k ",:seed) * 100)::numeric, 4)";
    else v="round(public.bench_logn(g.id," k ",:seed," mu[n] "," sg[n] ")::numeric, " p ")";
  } else if(kind=="date"){
    if(n=="txn_date") v="date \x272024-01-01\x27 + floor(public.bench_u(g.id," k ",:seed) * 1096)::int";
    else if(n=="expiry_date") v="date \x272024-01-01\x27 + floor(public.bench_u(g.id,13,:seed) * 1096)::int + 365 + floor(public.bench_u(g.id," k ",:seed) * 1095)::int";
    else v="date \x272024-01-01\x27 + floor(public.bench_u(g.id,13,:seed) * 1096)::int + floor(public.bench_u(g.id," k ",:seed) * " off[n] ")::int";
  } else if(kind=="ts"){
    if(n=="created_at") v="timestamptz \x272024-01-01 00:00:00+00\x27 + (floor(public.bench_u(g.id,13,:seed) * 1096)::int * 86400 + floor(public.bench_u(g.id," k ",:seed) * 86400)::int) * interval \x271 second\x27";
    else v="timestamptz \x272024-01-01 00:00:00+00\x27 + (floor(public.bench_u(g.id,13,:seed) * 1096)::int * 86400 + floor(public.bench_u(g.id,17,:seed) * 86400)::int + floor(public.bench_u(g.id," k ",:seed) * 172800)::int) * interval \x271 second\x27";
  } else if(kind=="bool"){
    v="public.bench_u(g.id," k ",:seed) < " bool[n];
  } else if(kind=="str"){
    s=(n in sk)?sk[n]:1; w=length(p ""); wd=(p>=1000000)?7:length(p "");
    v="CASE WHEN public.bench_rank(g.id," k ",:seed," p "," s ") % 2 = 0 THEN upper(\x27" pf[n] "\x27) ELSE \x27" pf[n] "\x27 END || lpad(public.bench_rank(g.id," k ",:seed," p "," s ")::text, " wd ", \x270\x27)";
  } else {
    refk++; s=(n in sk)?sk[n]:1;
    v=refk "::bigint * 1000000000 + public.bench_rank(g.id," k ",:seed," p "," s ")";
  }
  printf "  CASE WHEN public.bench_has(g.id,%d,:seed) THEN %s END%s\n", k, v, (k<56?",":"")
}' meta/fields.tsv
cat <<'FTR'
FROM (SELECT 10000000000 + s AS id FROM generate_series(1, :n) AS s) g;

ANALYZE public.tx_wide;
FTR

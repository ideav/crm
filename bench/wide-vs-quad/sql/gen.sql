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
  CASE WHEN public.bench_has(g.id,1,:seed) THEN round(public.bench_logn(g.id,1,:seed,4,1.6)::numeric, 2) END,
  CASE WHEN public.bench_has(g.id,2,:seed) THEN round(public.bench_logn(g.id,2,:seed,1.5,1.2)::numeric, 2) END,
  CASE WHEN public.bench_has(g.id,3,:seed) THEN round(public.bench_logn(g.id,3,:seed,0,1.2)::numeric, 6) END,
  CASE WHEN public.bench_has(g.id,4,:seed) THEN round(public.bench_logn(g.id,4,:seed,8,1.5)::numeric, 2) END,
  CASE WHEN public.bench_has(g.id,5,:seed) THEN round(public.bench_logn(g.id,5,:seed,4,1.6)::numeric, 2) END,
  CASE WHEN public.bench_has(g.id,6,:seed) THEN round(public.bench_logn(g.id,6,:seed,2,1.3)::numeric, 2) END,
  CASE WHEN public.bench_has(g.id,7,:seed) THEN round(public.bench_logn(g.id,7,:seed,1,1.2)::numeric, 2) END,
  CASE WHEN public.bench_has(g.id,8,:seed) THEN round(public.bench_logn(g.id,8,:seed,7,1)::numeric, 2) END,
  CASE WHEN public.bench_has(g.id,9,:seed) THEN round(public.bench_logn(g.id,9,:seed,1.5,1)::numeric, 2) END,
  CASE WHEN public.bench_has(g.id,10,:seed) THEN round((public.bench_u(g.id,10,:seed) * 20)::numeric, 4) END,
  CASE WHEN public.bench_has(g.id,11,:seed) THEN round((public.bench_u(g.id,11,:seed) * 100)::numeric, 4) END,
  CASE WHEN public.bench_has(g.id,12,:seed) THEN round(public.bench_logn(g.id,12,:seed,4,1.7)::numeric, 2) END,
  CASE WHEN public.bench_has(g.id,13,:seed) THEN date '2024-01-01' + floor(public.bench_u(g.id,13,:seed) * 1096)::int END,
  CASE WHEN public.bench_has(g.id,14,:seed) THEN date '2024-01-01' + floor(public.bench_u(g.id,13,:seed) * 1096)::int + floor(public.bench_u(g.id,14,:seed) * 3)::int END,
  CASE WHEN public.bench_has(g.id,15,:seed) THEN date '2024-01-01' + floor(public.bench_u(g.id,13,:seed) * 1096)::int + floor(public.bench_u(g.id,15,:seed) * 3)::int END,
  CASE WHEN public.bench_has(g.id,16,:seed) THEN date '2024-01-01' + floor(public.bench_u(g.id,13,:seed) * 1096)::int + 365 + floor(public.bench_u(g.id,16,:seed) * 1095)::int END,
  CASE WHEN public.bench_has(g.id,17,:seed) THEN timestamptz '2024-01-01 00:00:00+00' + (floor(public.bench_u(g.id,13,:seed) * 1096)::int * 86400 + floor(public.bench_u(g.id,17,:seed) * 86400)::int) * interval '1 second' END,
  CASE WHEN public.bench_has(g.id,18,:seed) THEN timestamptz '2024-01-01 00:00:00+00' + (floor(public.bench_u(g.id,13,:seed) * 1096)::int * 86400 + floor(public.bench_u(g.id,17,:seed) * 86400)::int + floor(public.bench_u(g.id,18,:seed) * 172800)::int) * interval '1 second' END,
  CASE WHEN public.bench_has(g.id,19,:seed) THEN timestamptz '2024-01-01 00:00:00+00' + (floor(public.bench_u(g.id,13,:seed) * 1096)::int * 86400 + floor(public.bench_u(g.id,17,:seed) * 86400)::int + floor(public.bench_u(g.id,19,:seed) * 172800)::int) * interval '1 second' END,
  CASE WHEN public.bench_has(g.id,20,:seed) THEN timestamptz '2024-01-01 00:00:00+00' + (floor(public.bench_u(g.id,13,:seed) * 1096)::int * 86400 + floor(public.bench_u(g.id,17,:seed) * 86400)::int + floor(public.bench_u(g.id,20,:seed) * 172800)::int) * interval '1 second' END,
  CASE WHEN public.bench_has(g.id,21,:seed) THEN public.bench_u(g.id,21,:seed) < 0.1 END,
  CASE WHEN public.bench_has(g.id,22,:seed) THEN public.bench_u(g.id,22,:seed) < 0.55 END,
  CASE WHEN public.bench_has(g.id,23,:seed) THEN public.bench_u(g.id,23,:seed) < 0.08 END,
  CASE WHEN public.bench_has(g.id,24,:seed) THEN public.bench_u(g.id,24,:seed) < 0.001 END,
  CASE WHEN public.bench_has(g.id,25,:seed) THEN CASE WHEN public.bench_rank(g.id,25,:seed,2,1) % 2 = 0 THEN upper('Tg') ELSE 'Tg' END || lpad(public.bench_rank(g.id,25,:seed,2,1)::text, 1, '0') END,
  CASE WHEN public.bench_has(g.id,26,:seed) THEN CASE WHEN public.bench_rank(g.id,26,:seed,4,1) % 2 = 0 THEN upper('Br') ELSE 'Br' END || lpad(public.bench_rank(g.id,26,:seed,4,1)::text, 1, '0') END,
  CASE WHEN public.bench_has(g.id,27,:seed) THEN CASE WHEN public.bench_rank(g.id,27,:seed,6,1) % 2 = 0 THEN upper('St') ELSE 'St' END || lpad(public.bench_rank(g.id,27,:seed,6,1)::text, 1, '0') END,
  CASE WHEN public.bench_has(g.id,28,:seed) THEN CASE WHEN public.bench_rank(g.id,28,:seed,8,1) % 2 = 0 THEN upper('Cur') ELSE 'Cur' END || lpad(public.bench_rank(g.id,28,:seed,8,1)::text, 1, '0') END,
  CASE WHEN public.bench_has(g.id,29,:seed) THEN CASE WHEN public.bench_rank(g.id,29,:seed,9,1) % 2 = 0 THEN upper('Net') ELSE 'Net' END || lpad(public.bench_rank(g.id,29,:seed,9,1)::text, 1, '0') END,
  CASE WHEN public.bench_has(g.id,30,:seed) THEN CASE WHEN public.bench_rank(g.id,30,:seed,12,1) % 2 = 0 THEN upper('Ch') ELSE 'Ch' END || lpad(public.bench_rank(g.id,30,:seed,12,1)::text, 2, '0') END,
  CASE WHEN public.bench_has(g.id,31,:seed) THEN CASE WHEN public.bench_rank(g.id,31,:seed,15,1) % 2 = 0 THEN upper('Pos') ELSE 'Pos' END || lpad(public.bench_rank(g.id,31,:seed,15,1)::text, 2, '0') END,
  CASE WHEN public.bench_has(g.id,32,:seed) THEN CASE WHEN public.bench_rank(g.id,32,:seed,20,1) % 2 = 0 THEN upper('Tt') ELSE 'Tt' END || lpad(public.bench_rank(g.id,32,:seed,20,1)::text, 2, '0') END,
  CASE WHEN public.bench_has(g.id,33,:seed) THEN CASE WHEN public.bench_rank(g.id,33,:seed,45,1) % 2 = 0 THEN upper('Cat') ELSE 'Cat' END || lpad(public.bench_rank(g.id,33,:seed,45,1)::text, 2, '0') END,
  CASE WHEN public.bench_has(g.id,34,:seed) THEN CASE WHEN public.bench_rank(g.id,34,:seed,60,1) % 2 = 0 THEN upper('Dc') ELSE 'Dc' END || lpad(public.bench_rank(g.id,34,:seed,60,1)::text, 2, '0') END,
  CASE WHEN public.bench_has(g.id,35,:seed) THEN CASE WHEN public.bench_rank(g.id,35,:seed,150,1) % 2 = 0 THEN upper('Pr') ELSE 'Pr' END || lpad(public.bench_rank(g.id,35,:seed,150,1)::text, 3, '0') END,
  CASE WHEN public.bench_has(g.id,36,:seed) THEN CASE WHEN public.bench_rank(g.id,36,:seed,200,3) % 2 = 0 THEN upper('Ct') ELSE 'Ct' END || lpad(public.bench_rank(g.id,36,:seed,200,3)::text, 3, '0') END,
  CASE WHEN public.bench_has(g.id,37,:seed) THEN CASE WHEN public.bench_rank(g.id,37,:seed,400,2) % 2 = 0 THEN upper('Mcc') ELSE 'Mcc' END || lpad(public.bench_rank(g.id,37,:seed,400,2)::text, 3, '0') END,
  CASE WHEN public.bench_has(g.id,38,:seed) THEN CASE WHEN public.bench_rank(g.id,38,:seed,1200,1) % 2 = 0 THEN upper('Bk') ELSE 'Bk' END || lpad(public.bench_rank(g.id,38,:seed,1200,1)::text, 4, '0') END,
  CASE WHEN public.bench_has(g.id,39,:seed) THEN CASE WHEN public.bench_rank(g.id,39,:seed,3000,2) % 2 = 0 THEN upper('City') ELSE 'City' END || lpad(public.bench_rank(g.id,39,:seed,3000,2)::text, 4, '0') END,
  CASE WHEN public.bench_has(g.id,40,:seed) THEN CASE WHEN public.bench_rank(g.id,40,:seed,8000,1) % 2 = 0 THEN upper('Bin') ELSE 'Bin' END || lpad(public.bench_rank(g.id,40,:seed,8000,1)::text, 4, '0') END,
  CASE WHEN public.bench_has(g.id,41,:seed) THEN CASE WHEN public.bench_rank(g.id,41,:seed,50000,1) % 2 = 0 THEN upper('Term') ELSE 'Term' END || lpad(public.bench_rank(g.id,41,:seed,50000,1)::text, 5, '0') END,
  CASE WHEN public.bench_has(g.id,42,:seed) THEN CASE WHEN public.bench_rank(g.id,42,:seed,65000,1) % 2 = 0 THEN upper('Ip') ELSE 'Ip' END || lpad(public.bench_rank(g.id,42,:seed,65000,1)::text, 5, '0') END,
  CASE WHEN public.bench_has(g.id,43,:seed) THEN CASE WHEN public.bench_rank(g.id,43,:seed,100000,1) % 2 = 0 THEN upper('Bat') ELSE 'Bat' END || lpad(public.bench_rank(g.id,43,:seed,100000,1)::text, 6, '0') END,
  CASE WHEN public.bench_has(g.id,44,:seed) THEN CASE WHEN public.bench_rank(g.id,44,:seed,250000,1) % 2 = 0 THEN upper('Dev') ELSE 'Dev' END || lpad(public.bench_rank(g.id,44,:seed,250000,1)::text, 6, '0') END,
  CASE WHEN public.bench_has(g.id,45,:seed) THEN CASE WHEN public.bench_rank(g.id,45,:seed,500000,1) % 2 = 0 THEN upper('Au') ELSE 'Au' END || lpad(public.bench_rank(g.id,45,:seed,500000,1)::text, 6, '0') END,
  CASE WHEN public.bench_has(g.id,46,:seed) THEN CASE WHEN public.bench_rank(g.id,46,:seed,1000000,1) % 2 = 0 THEN upper('Rrn') ELSE 'Rrn' END || lpad(public.bench_rank(g.id,46,:seed,1000000,1)::text, 7, '0') END,
  CASE WHEN public.bench_has(g.id,47,:seed) THEN CASE WHEN public.bench_rank(g.id,47,:seed,1000000,1) % 2 = 0 THEN upper('Arn') ELSE 'Arn' END || lpad(public.bench_rank(g.id,47,:seed,1000000,1)::text, 7, '0') END,
  CASE WHEN public.bench_has(g.id,48,:seed) THEN CASE WHEN public.bench_rank(g.id,48,:seed,1000000,1) % 2 = 0 THEN upper('Ext') ELSE 'Ext' END || lpad(public.bench_rank(g.id,48,:seed,1000000,1)::text, 7, '0') END,
  CASE WHEN public.bench_has(g.id,49,:seed) THEN 1::bigint * 1000000000 + public.bench_rank(g.id,49,:seed,50,1) END,
  CASE WHEN public.bench_has(g.id,50,:seed) THEN 2::bigint * 1000000000 + public.bench_rank(g.id,50,:seed,80,1) END,
  CASE WHEN public.bench_has(g.id,51,:seed) THEN 3::bigint * 1000000000 + public.bench_rank(g.id,51,:seed,500,1) END,
  CASE WHEN public.bench_has(g.id,52,:seed) THEN 4::bigint * 1000000000 + public.bench_rank(g.id,52,:seed,30000,1) END,
  CASE WHEN public.bench_has(g.id,53,:seed) THEN 5::bigint * 1000000000 + public.bench_rank(g.id,53,:seed,50000,5) END,
  CASE WHEN public.bench_has(g.id,54,:seed) THEN 6::bigint * 1000000000 + public.bench_rank(g.id,54,:seed,100000,4) END,
  CASE WHEN public.bench_has(g.id,55,:seed) THEN 7::bigint * 1000000000 + public.bench_rank(g.id,55,:seed,200000,1) END,
  CASE WHEN public.bench_has(g.id,56,:seed) THEN 8::bigint * 1000000000 + public.bench_rank(g.id,56,:seed,500000,1) END
FROM (SELECT 10000000000 + s AS id FROM generate_series(1, :n) AS s) g;

ANALYZE public.tx_wide;

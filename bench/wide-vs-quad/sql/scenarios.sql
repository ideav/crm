-- Список сценариев и генерация наборов параметров под фактические данные tx_wide.
-- Запуск: psql -v kcount=64 -v seed=42 -f scenarios.sql   (после gen.sql и загрузки bench_fields)

-- Выборка строк для подбора значений (≈20 000 строк, детерминированно)
DROP TABLE IF EXISTS public.bench_sample;
CREATE TABLE public.bench_sample AS
SELECT * FROM public.tx_wide
WHERE hashint8(id # 99) % GREATEST(1, (SELECT count(*) FROM public.tx_wide) / 20000) = 0;
ANALYZE public.bench_sample;

TRUNCATE public.bench_scen, public.bench_params;

-- Одно поле: тип x (=, диапазон, префикс) x селективность.
--   one  — порядка одной строки;  p01 — порядка 0,1 %;  p10 — порядка 10 %.
-- Фактическое число найденных строк для каждого набора параметров — bench_params.n.
INSERT INTO public.bench_scen (scen, grp, sel, ord, preds, frac, digits, fixed) VALUES
 -- NUMERIC (суммы, логнормальное распределение)
 ('num_amount_eq',           'eq',     'one', 10, '[{"f":"amount","op":"eq"}]',  NULL, NULL, NULL),
 ('num_amount_rng_p01',      'range',  'p01', 11, '[{"f":"amount","op":"rng"}]', 0.001, NULL, NULL),
 ('num_amount_rng_p10',      'range',  'p10', 12, '[{"f":"amount","op":"rng"}]', 0.10, NULL, NULL),
 -- DATE (3 года: одно значение ≈ 0,1 %)
 ('date_txn_eq',             'eq',     'p01', 20, '[{"f":"txn_date","op":"eq"}]',  NULL, NULL, NULL),
 ('date_txn_rng_p01',        'range',  'p01', 21, '[{"f":"txn_date","op":"rng"}]', 0.001, NULL, NULL),
 ('date_txn_rng_p10',        'range',  'p10', 22, '[{"f":"txn_date","op":"rng"}]', 0.10, NULL, NULL),
 -- TIMESTAMPTZ (секундная точность: = даёт порядка одной строки)
 ('ts_created_eq',           'eq',     'one', 30, '[{"f":"created_at","op":"eq"}]',  NULL, NULL, NULL),
 ('ts_created_rng_p01',      'range',  'p01', 31, '[{"f":"created_at","op":"rng"}]', 0.001, NULL, NULL),
 ('ts_created_rng_p10',      'range',  'p10', 32, '[{"f":"created_at","op":"rng"}]', 0.10, NULL, NULL),
 -- BOOLEAN
 ('bool_suspect_eq',         'eq',     'p01', 40, '[{"f":"is_suspect","op":"eq"}]',       NULL, NULL, 't'),
 ('bool_international_eq',   'eq',     'p10', 41, '[{"f":"is_international","op":"eq"}]', NULL, NULL, 't'),
 -- строки-коды: равенство без учёта регистра
 ('str_rrn_eq',              'eq',     'one', 50, '[{"f":"s_rrn","op":"eq"}]',       NULL, NULL, NULL),
 ('str_bank_eq',             'eq',     'p01', 51, '[{"f":"s_bank_code","op":"eq"}]', NULL, NULL, NULL),
 ('str_channel_eq',          'eq',     'p10', 52, '[{"f":"s_channel","op":"eq"}]',   NULL, NULL, NULL),
 -- строки-коды: префикс без учёта регистра
 ('str_rrn_pfx_one',         'prefix', 'one', 53, '[{"f":"s_rrn","op":"pfx"}]',         NULL, 6, NULL),
 ('str_batch_pfx_p01',       'prefix', 'p01', 54, '[{"f":"s_batch_no","op":"pfx"}]',    NULL, 3, NULL),
 ('str_terminal_pfx_p10',    'prefix', 'p10', 55, '[{"f":"s_terminal_id","op":"pfx"}]', NULL, 1, NULL),
 -- ссылки
 ('ref_customer_eq',         'eq',     'one', 60, '[{"f":"r_customer","op":"eq"}]',     NULL, NULL, NULL),
 ('ref_branch_eq',           'eq',     'p01', 61, '[{"f":"r_branch","op":"eq"}]',       NULL, NULL, NULL),
 ('ref_merchant_eq',         'eq',     'mixed', 62, '[{"f":"r_merchant","op":"eq"}]',   NULL, NULL, NULL),
 ('ref_merchant_top_eq',     'eq',     'p10', 63, '[{"f":"r_merchant","op":"eq"}]',     NULL, NULL, '5000000001');

-- Канонические значения из строки (jsonb) для комбинаций: (a, b) по типу и операции
CREATE OR REPLACE FUNCTION public.bench_canon(kind text, op text, v text, OUT a text, OUT b text)
LANGUAGE plpgsql IMMUTABLE AS
$fn$
BEGIN
  IF kind = 'num' THEN
    IF op = 'rng' THEN a := (v::numeric * 0.8)::text; b := (v::numeric * 1.25)::text; ELSE a := v; END IF;
  ELSIF kind = 'date' THEN
    IF op = 'rng' THEN a := (v::date - 30)::text; b := (v::date + 30)::text; ELSE a := v; END IF;
  ELSIF kind = 'ts' THEN
    IF op = 'rng' THEN a := (extract(epoch FROM v::timestamptz)::bigint - 172800)::text; b := (extract(epoch FROM v::timestamptz)::bigint + 172800)::text;
    ELSE a := extract(epoch FROM v::timestamptz)::bigint::text; END IF;
  ELSIF kind = 'bool' THEN
    a := CASE WHEN v = 'true' THEN 't' ELSE 'f' END;
  ELSIF kind = 'str' THEN
    IF op = 'pfx' THEN a := upper(left(v, greatest(2, length(v) - 3))); ELSE a := upper(v); END IF;
  ELSE
    a := v;
  END IF;
END
$fn$;

-- Комбинации 2/3/5 полей: по 8 наборов каждого размера, поля и операции выбираются детерминированно (seed);
-- значения параметров берутся из реально существующей строки (результат непуст).
CREATE OR REPLACE FUNCTION public.bench_make_combos(p_seed int) RETURNS void
LANGUAGE plpgsql AS
$fn$
DECLARE sz int; j int; flds text[]; preds jsonb; ord int := 100;
BEGIN
  FOREACH sz IN ARRAY ARRAY[2, 3, 5] LOOP
    FOR j IN 1..8 LOOP
      SELECT array_agg(name ORDER BY h) INTO flds FROM (
        SELECT name, hashtext(name || ':' || sz || ':' || j || ':' || p_seed) AS h
        FROM public.bench_fields WHERE kind <> 'txn' ORDER BY 2 LIMIT sz) x;
      SELECT jsonb_agg(jsonb_build_object('f', f.name, 'op',
               CASE WHEN f.kind IN ('num', 'date', 'ts') THEN 'rng'
                    WHEN f.kind = 'str' AND hashtext(f.name || j) % 2 = 0 THEN 'pfx'
                    ELSE 'eq' END) ORDER BY ord_i)
        INTO preds
        FROM unnest(flds) WITH ORDINALITY AS u(fname, ord_i)
        JOIN public.bench_fields f ON f.name = u.fname;
      ord := ord + 1;
      INSERT INTO public.bench_scen (scen, grp, sel, ord, preds)
      VALUES (format('combo%s_%s', sz, j), 'combo' || sz, 'mixed', ord, preds);
    END LOOP;
  END LOOP;
END
$fn$;

CREATE OR REPLACE FUNCTION public.bench_make_params(kcount int, p_seed int) RETURNS void
LANGUAGE plpgsql AS
$fn$
DECLARE
  s public.bench_scen%ROWTYPE; fl public.bench_fields%ROWTYPE; p jsonb; k int; i int;
  qall text[]; pcts float8[]; r jsonb; a text; b text; v text; alpha int;
  lits record; cols_w text[]; cols_q text[]; cand jsonb[]; w_all text[]; q_all text[]; npred int;
BEGIN
  FOR s IN SELECT * FROM public.bench_scen ORDER BY ord LOOP
    npred := jsonb_array_length(s.preds);
    qall := NULL;
    IF npred = 1 AND s.preds->0->>'op' = 'rng' THEN
      -- квантили столбца: одна выборка на сценарий; начало диапазона случайно, длина — доля frac
      SELECT * INTO fl FROM public.bench_fields WHERE name = s.preds->0->>'f';
      SELECT array_agg(x ORDER BY o) INTO pcts FROM (
        SELECT 2 * kk - 1 AS o, ((hashint8(kk * 31 + hashtext(s.scen) # p_seed) & 1048575) / 1048576.0) * (1 - s.frac) AS x FROM generate_series(1, kcount) kk
        UNION ALL
        SELECT 2 * kk, ((hashint8(kk * 31 + hashtext(s.scen) # p_seed) & 1048575) / 1048576.0) * (1 - s.frac) + s.frac FROM generate_series(1, kcount) kk) z;
      EXECUTE format('SELECT (percentile_disc($1) WITHIN GROUP (ORDER BY %I))::text[] FROM public.tx_wide', fl.name) INTO qall USING pcts;
    END IF;
    FOR k IN 1..kcount LOOP
      w_all := ARRAY[]::text[]; q_all := ARRAY[]::text[];
      -- строка-образец: одна на набор параметров; для комбинации — со всеми нужными полями не NULL
      EXECUTE format('SELECT to_jsonb(t) FROM (SELECT * FROM public.bench_sample WHERE %s ORDER BY hashint8(id # %s) LIMIT 1) t',
        (SELECT string_agg(format('%I IS NOT NULL', e->>'f'), ' AND ') FROM jsonb_array_elements(s.preds) e),
        (k * 7919 + hashtext(s.scen))::bigint) INTO r;
      i := 0;
      FOR p IN SELECT * FROM jsonb_array_elements(s.preds) LOOP
        i := i + 1;
        SELECT * INTO fl FROM public.bench_fields WHERE name = p->>'f';
        v := r->>(p->>'f');
        IF s.fixed IS NOT NULL THEN
          a := s.fixed; b := NULL;
        ELSIF npred = 1 AND p->>'op' = 'rng' THEN
          -- диапазон на долю frac значений: границы — квантили столбца со случайным началом
          a := qall[2 * k - 1]; b := qall[2 * k];
          IF fl.kind = 'ts' THEN
            a := extract(epoch FROM a::timestamptz)::bigint::text; b := extract(epoch FROM b::timestamptz)::bigint::text;
          END IF;
        ELSIF npred = 1 AND p->>'op' = 'pfx' THEN
          alpha := length(substring(v FROM '^[A-Za-z]+'));
          a := upper(left(v, alpha + s.digits)); b := NULL;
        ELSE
          SELECT c.a, c.b INTO a, b FROM public.bench_canon(fl.kind, p->>'op', v) c;
        END IF;
        SELECT * INTO lits FROM public.bench_lits(fl.kind, p->>'op', a, b);
        w_all := w_all || COALESCE(lits.wa, '') || COALESCE(lits.wb, '');
        q_all := q_all || COALESCE(lits.qa, '') || COALESCE(lits.qb, '');
      END LOOP;
      -- w_all/q_all: по 2 элемента на предикат (a, b); добиваем до 5 предикатов
      WHILE array_length(w_all, 1) < 10 LOOP w_all := w_all || ''::text; q_all := q_all || ''::text; END LOOP;
      INSERT INTO public.bench_params VALUES (s.scen, k, NULL,
        nullif(w_all[1], ''), nullif(w_all[2], ''), nullif(w_all[3], ''), nullif(w_all[4], ''), nullif(w_all[5], ''),
        nullif(w_all[6], ''), nullif(w_all[7], ''), nullif(w_all[8], ''), nullif(w_all[9], ''), nullif(w_all[10], ''),
        nullif(q_all[1], ''), nullif(q_all[2], ''), nullif(q_all[3], ''), nullif(q_all[4], ''), nullif(q_all[5], ''),
        nullif(q_all[6], ''), nullif(q_all[7], ''), nullif(q_all[8], ''), nullif(q_all[9], ''), nullif(q_all[10], ''));
    END LOOP;
  END LOOP;
END
$fn$;

-- Фактическое число найденных строк (по tx_wide) — для отчёта о селективности
CREATE OR REPLACE FUNCTION public.bench_fill_counts() RETURNS void
LANGUAGE plpgsql AS
$fn$
DECLARE s record; kk int; c bigint;
BEGIN
  FOR s IN SELECT b.scen FROM public.bench_scen b LOOP
    FOR kk IN SELECT t.k FROM public.bench_params t WHERE t.scen = s.scen LOOP
      EXECUTE public.bench_instantiate(s.scen, 'wide', 'count', kk) INTO c;
      UPDATE public.bench_params p SET n = c WHERE p.scen = s.scen AND p.k = kk;
    END LOOP;
  END LOOP;
END
$fn$;

-- Эквивалентность результатов: число строк по q совпадает с wide на первых nk наборах каждого сценария.
-- Возвращает несовпадения (пусто = эквивалентны).
CREATE OR REPLACE FUNCTION public.bench_check_counts(nk int DEFAULT 3)
RETURNS TABLE (scen text, k int, wide_n bigint, q_n bigint)
LANGUAGE plpgsql AS
$fn$
DECLARE s record; kk int; cw bigint; cq bigint;
BEGIN
  FOR s IN SELECT b.scen FROM public.bench_scen b ORDER BY b.ord LOOP
    FOR kk IN 1..nk LOOP
      EXECUTE public.bench_instantiate(s.scen, 'wide', 'count', kk) INTO cw;
      EXECUTE public.bench_instantiate(s.scen, 'q', 'count', kk) INTO cq;
      IF cw IS DISTINCT FROM cq THEN scen := s.scen; k := kk; wide_n := cw; q_n := cq; RETURN NEXT; END IF;
    END LOOP;
  END LOOP;
END
$fn$;

SELECT public.bench_make_combos(:seed);
SELECT public.bench_make_params(:kcount, :seed);
SELECT public.bench_fill_counts();
ANALYZE public.bench_params;

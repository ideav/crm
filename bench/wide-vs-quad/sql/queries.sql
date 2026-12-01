-- Сценарии поиска и их SQL для обеих сторон.
--
-- Сторона q: текст запроса — тот, что ядро строит конструктором фильтров (node/src/core/filter.ts) для
-- GET /objects/{термин}?f{реквизит}=...: снят из журнала PostgreSQL (log_statement=all) при реальных REST-запросах;
-- здесь он параметризован (значения-литералы подставляет pgbench из таблицы bench_params).
-- Сторона wide: эквивалентный SQL по tx_wide (btree по колонке; строки — lower(col) text_pattern_ops).
--
-- Режимы: ids  — страница идентификаторов (ORDER BY имя, id LIMIT 20), как первый запрос списка ядра;
--         full — страница с полными данными объектов: для q — второй запрос ядра (все строки выбранных
--                объектов), для wide — SELECT * того же запроса.
--         count — число строк без LIMIT (проверка эквивалентности результатов).

CREATE TABLE IF NOT EXISTS public.bench_scen (
  scen   text PRIMARY KEY,
  grp    text NOT NULL,      -- eq | range | prefix | combo2 | combo3 | combo5
  sel    text NOT NULL,      -- целевая селективность: one | p01 (0,1 %) | p10 (10 %) | mixed
  ord    int  NOT NULL,
  preds  jsonb NOT NULL,     -- [{"f": поле, "op": eq|rng|pfx}, ...]
  frac   float8,             -- для диапазонов: доля значений
  digits int,                -- для префиксов: число цифр после буквенной части
  fixed  text                -- фиксированное значение (самый «тяжёлый» мерчант)
);

CREATE TABLE IF NOT EXISTS public.bench_params (
  scen text NOT NULL, k int NOT NULL, n bigint,
  w1a text, w1b text, w2a text, w2b text, w3a text, w3b text, w4a text, w4b text, w5a text, w5b text,
  q1a text, q1b text, q2a text, q2b text, q3a text, q3b text, q4a text, q4b text, q5a text, q5b text,
  PRIMARY KEY (scen, k)
);

-- bytea-значение как SQL-литерал
CREATE OR REPLACE FUNCTION public.bench_blit(b bytea) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT format('%L::bytea', '\x' || encode(b, 'hex')) $$;

-- Литералы параметров по канонической форме значения.
--   num: десятичное; date: YYYY-MM-DD; ts: unix-секунды; bool: t/f; str: текст как ввёл пользователь
--   (регистр не важен); ref: номер объекта.
CREATE OR REPLACE FUNCTION public.bench_lits(kind text, op text, a text, b text,
                                              OUT wa text, OUT wb text, OUT qa text, OUT qb text)
LANGUAGE plpgsql IMMUTABLE AS
$fn$
BEGIN
  IF kind = 'num' THEN
    wa := quote_literal(a); wb := quote_literal(b);
    qa := public.bench_blit(public.val_enc_data(a, 13)); qb := public.bench_blit(public.val_enc_data(b, 13));
  ELSIF kind = 'date' THEN
    wa := quote_literal(a); wb := quote_literal(b);
    qa := public.bench_blit(public.val_enc_data(to_char(a::date, 'YYYYMMDD'), 9));
    qb := public.bench_blit(public.val_enc_data(to_char(b::date, 'YYYYMMDD'), 9));
  ELSIF kind = 'ts' THEN
    wa := quote_literal(to_timestamp(a::bigint)::text); wb := quote_literal(to_timestamp(b::bigint)::text);
    qa := public.bench_blit(public.val_enc_data(a, 4)); qb := public.bench_blit(public.val_enc_data(b, 4));
  ELSIF kind = 'bool' THEN
    wa := quote_literal(a);
    qa := public.bench_blit(public.val_enc_data(CASE WHEN a = 't' THEN '1' ELSE '0' END, 11));
  ELSIF kind = 'str' THEN
    -- регистр не важен: у ядра ключ — fold (lower, ICU) строки; у wide — lower(col) = lower(значение)
    IF op = 'eq' THEN
      wa := quote_literal(lower(a));
      qa := public.bench_blit(decode('30', 'hex') || convert_to(lower(a COLLATE "und-x-icu"), 'UTF8') || decode('00', 'hex'));
    ELSE
      wa := quote_literal(lower(a) || '%');
      qa := public.bench_blit(decode('30', 'hex') || convert_to(lower(a COLLATE "und-x-icu"), 'UTF8'));
    END IF;
  ELSE -- ref
    wa := quote_literal(a); qa := a;
  END IF;
END
$fn$;

-- Условие поиска по одному полю: sql с переменными pgbench (:w{i}a, :q{i}a ...).
-- Для q возвращает также JOIN-фрагмент (как строит ядро: LEFT JOIN на значение реквизита).
CREATE OR REPLACE FUNCTION public.bench_pred(side text, i int, f text, op text, OUT joinsql text, OUT wheresql text)
LANGUAGE plpgsql STABLE AS
$fn$
DECLARE fl public.bench_fields%ROWTYPE; a text; va text; vb text; col text;
BEGIN
  SELECT * INTO fl FROM public.bench_fields WHERE name = f;
  IF side = 'wide' THEN
    va := ':w' || i || 'a'; vb := ':w' || i || 'b'; col := quote_ident(f);
    joinsql := '';
    wheresql := CASE
      WHEN fl.kind = 'str' AND op = 'eq'  THEN format('lower(%s) = %s', col, va)
      WHEN fl.kind = 'str' AND op = 'pfx' THEN format('lower(%s) LIKE %s', col, va)
      WHEN op = 'eq'                      THEN format('%s = %s', col, va)
      ELSE format('(%s >= %s AND %s <= %s)', col, va, col, vb) END;
  ELSE
    va := ':q' || i || 'a'; vb := ':q' || i || 'b'; a := 'a' || fl.req_id;
    IF fl.kind = 'ref' THEN
      -- ссылка хранится «наоборот» (t = номер цели): так её соединяет конструктор фильтров ядра (ref-join)
      joinsql := format($$LEFT JOIN LATERAL (SELECT r%1$s.* FROM "tx"."q" r%1$s WHERE r%1$s.up=obj.id AND substring(r%1$s.val FOR 512) = %2$s::bytea AND EXISTS (SELECT 1 FROM "tx"."q" r%1$s_x WHERE r%1$s_x.id=r%1$s.t AND r%1$s_x.t=%3$s)) r%1$s ON true LEFT JOIN "tx"."q" a%1$s ON a%1$s.id=r%1$s.t AND a%1$s.t=%3$s$$,
                        fl.req_id, quote_literal('\x' || encode(public.val_enc_int(fl.req_id::int8), 'hex')), fl.target_term);
      wheresql := format('a%s.id = %s', fl.req_id, va);
    ELSE
      joinsql := format('LEFT JOIN "tx"."q" a%1$s ON a%1$s.up=obj.id AND a%1$s.t=%1$s', fl.req_id);
      wheresql := CASE
        WHEN fl.kind = 'str' AND op = 'eq' THEN format(
          '((substring(%1$s.val FOR 512) >= substring(%2$s FOR 512) AND substring(%1$s.val FOR 512) <= substring(%2$s || ''\xff''::bytea FOR 512) AND CASE WHEN %1$s.val IS NULL THEN NULL WHEN substring(%1$s.val FOR length(%2$s)) = %2$s THEN true ELSE false END) AND (length(%2$s) > 1 OR %1$s.val = %2$s))', a, va)
        WHEN fl.kind = 'str' THEN format(
          '(substring(%1$s.val FOR 512) >= substring(%2$s FOR 512) AND substring(%1$s.val FOR 512) <= substring(%2$s || ''\xff''::bytea FOR 512) AND CASE WHEN %1$s.val IS NULL THEN NULL WHEN substring(%1$s.val FOR length(%2$s)) = %2$s THEN true ELSE false END)', a, va)
        WHEN op = 'eq' THEN format('(substring(%1$s.val FOR 512) = substring(%2$s FOR 512) AND %1$s.val = %2$s)', a, va)
        ELSE format('((substring(%1$s.val FOR 512) >= substring(%2$s FOR 512) AND %1$s.val >= %2$s) AND (substring(%1$s.val FOR 512) <= substring(%3$s FOR 512) AND %1$s.val <= %3$s))', a, va, vb)
      END;
    END IF;
  END IF;
END
$fn$;

-- SQL сценария для стороны (wide|q) и режима (ids|full|count) — с переменными :w1a/:q1a ... внутри.
CREATE OR REPLACE FUNCTION public.bench_sql(p_scen text, side text, mode text) RETURNS text
LANGUAGE plpgsql STABLE AS
$fn$
DECLARE s public.bench_scen%ROWTYPE; p jsonb; i int := 0; joins text := ''; wh text := ''; pj text; pw text; q text;
BEGIN
  SELECT * INTO s FROM public.bench_scen WHERE scen = p_scen;
  FOR p IN SELECT * FROM jsonb_array_elements(s.preds) LOOP
    i := i + 1;
    SELECT t.joinsql, t.wheresql INTO pj, pw FROM public.bench_pred(side, i, p->>'f', p->>'op') t;
    joins := joins || CASE WHEN pj = '' THEN '' ELSE E'\n  ' || pj END;
    wh := wh || CASE WHEN i = 1 THEN '' ELSE ' AND ' END || pw;
  END LOOP;
  IF side = 'wide' THEN
    q := CASE mode
      WHEN 'ids'   THEN format('SELECT id, tx_no FROM public.tx_wide WHERE %s ORDER BY tx_no COLLATE "C", id LIMIT 20', wh)
      WHEN 'full'  THEN format('SELECT * FROM public.tx_wide WHERE %s ORDER BY tx_no COLLATE "C", id LIMIT 20', wh)
      ELSE format('SELECT count(*) FROM public.tx_wide WHERE %s', wh) END;
  ELSE
    q := format($$SELECT obj.id, obj.val, obj.up, substring(obj.val FOR 512) AS _sort, COALESCE((SELECT CASE WHEN val_tag(ordrow.val) = 16 THEN val_int8(ordrow.val) END FROM "tx"."q" ordrow WHERE ordrow.up = obj.id AND ordrow.t = 0 LIMIT 1), CASE WHEN obj.up = 0 THEN 0 WHEN obj.id > 2147483647 THEN 2147483647 ELSE obj.id END) AS _ord
  FROM "tx"."q" obj%1$s
  WHERE obj.t = %2$s AND obj.up = 1 AND %3$s$$,
      joins, (SELECT term_id FROM public.bench_fields WHERE kind = 'txn'), wh);
    q := CASE mode
      WHEN 'count' THEN 'SELECT count(*) FROM (' || q || ') c'
      ELSE q || E'\n  ORDER BY _sort ASC NULLS LAST, obj.id ASC LIMIT 20 OFFSET 0' END;
  END IF;
  RETURN q;
END
$fn$;

-- Скрипт pgbench для сценария.
CREATE OR REPLACE FUNCTION public.bench_script(p_scen text, side text, mode text, kmax int DEFAULT 64) RETURNS text
LANGUAGE plpgsql STABLE AS
$fn$
DECLARE s public.bench_scen%ROWTYPE; i int; n int; cols text := ''; body text; pfx text := CASE WHEN side = 'wide' THEN 'w' ELSE 'q' END;
BEGIN
  SELECT * INTO s FROM public.bench_scen WHERE scen = p_scen;
  n := jsonb_array_length(s.preds);
  FOR i IN 1..n LOOP
    cols := cols || CASE WHEN i = 1 THEN '' ELSE ', ' END || pfx || i || 'a';
    IF (s.preds->(i-1)->>'op') = 'rng' THEN cols := cols || ', ' || pfx || i || 'b'; END IF;
  END LOOP;
  body := public.bench_sql(p_scen, side, CASE WHEN mode = 'full' AND side = 'q' THEN 'ids' ELSE mode END);
  IF mode = 'full' AND side = 'q' THEN
    -- второй запрос ядра: все строки выбранных объектов
    RETURN format(E'-- %s / %s / %s\n\\set k random(1, %s)\nSELECT %s FROM public.bench_params WHERE scen = ''%s'' AND k = :k \\gset\n'
      || E'SELECT quote_literal(coalesce(array_agg(id), ''{}'')::text) AS ids FROM (\n%s\n) s \\gset\n'
      || E'SELECT v.up, v.id, v.t, v.val, tg.t AS tgt_t FROM "tx"."q" v LEFT JOIN "tx"."q" tg ON tg.id = v.t WHERE v.up = ANY(:ids::int8[]);\n',
      p_scen, side, mode, kmax, cols, p_scen, body);
  END IF;
  RETURN format(E'-- %s / %s / %s\n\\set k random(1, %s)\nSELECT %s FROM public.bench_params WHERE scen = ''%s'' AND k = :k \\gset\n%s;\n',
    p_scen, side, mode, kmax, cols, p_scen, body);
END
$fn$;

-- Тот же SQL с подставленными значениями k-го набора параметров (проверка эквивалентности, подсчёт строк).
CREATE OR REPLACE FUNCTION public.bench_instantiate(p_scen text, side text, mode text, p_k int) RETURNS text
LANGUAGE plpgsql STABLE AS
$fn$
DECLARE q text := public.bench_sql(p_scen, side, mode); r jsonb; kname text; kval text;
BEGIN
  SELECT to_jsonb(t) INTO r FROM public.bench_params t WHERE scen = p_scen AND k = p_k;
  -- длинные имена переменных первыми не нужны: имена :w1a..:q5b одной длины
  FOR kname, kval IN SELECT e.key, e.value FROM jsonb_each_text(r) e WHERE e.key ~ '^[wq][1-5][ab]$' AND e.value IS NOT NULL LOOP
    q := replace(q, ':' || kname, kval);
  END LOOP;
  RETURN q;
END
$fn$;

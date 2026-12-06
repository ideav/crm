-- Таблица метаданных поля -> номера в q (meta/fields_ids.tsv). В q она не участвует.
CREATE TABLE IF NOT EXISTS public.bench_fields (
  pos int, name text, kind text, param text, term_id bigint, req_id text, target_term text
);

-- Заполнение q из tx_wide: данные гарантированно те же, что в широкой таблице.
-- Раскладка строк — как пишет ядро (проверена сверкой GET объекта через REST):
--   объект:                (id = номер объекта, up = 1,           t = термин «Транзакция», val = имя, кодек STRING)
--   значение реквизита:    (up = объект,        t = строка реквизита, val = значение по базовому типу)
--   ссылка (хранится «наоборот»): (up = объект, t = номер объекта-цели, val = INT(номер строки реквизита))
--   объект-справочник:     (id = k*10^9 + ранг, up = 1, t = термин-цель, val = имя)
-- NULL-поля строк не создают (разреженность). Строки пишутся «по транзакциям»: объект, затем его значения.
-- Требует: таблицу public.bench_fields (meta/fields_ids.tsv), кодек и таблицу из core_q.sql, tx_wide.

CREATE OR REPLACE FUNCTION public.bench_load_q(chunk bigint DEFAULT 100000) RETURNS bigint
LANGUAGE plpgsql AS
$fn$
DECLARE
  tx_term bigint;
  rows_sql text;
  lo bigint; hi bigint; maxid bigint; total bigint := 0; c bigint;
BEGIN
  SELECT term_id INTO tx_term FROM public.bench_fields WHERE kind = 'txn';

  -- справочники-цели ссылок
  INSERT INTO tx.q (id, up, t, val)
  SELECT f.ref_idx * 1000000000::bigint + g, 1, f.target_term::bigint,
         public.val_enc_text(initcap(replace(substr(f.name, 3), '_', ' ')) || ' ' || lpad(g::text, 7, '0'))
  FROM (SELECT *, row_number() OVER (ORDER BY pos) AS ref_idx FROM public.bench_fields WHERE kind = 'ref') f
  CROSS JOIN LATERAL generate_series(1, f.param::int) g;
  GET DIAGNOSTICS c = ROW_COUNT; total := total + c;

  -- строки VALUES (isobj, t, val, ok): по одной на поле + строка самого объекта
  SELECT string_agg(
    CASE f.kind
      WHEN 'num'  THEN format('(false, %s::int8, public.val_enc_data(w.%I::text, 13), w.%I IS NOT NULL)', f.req_id, f.name, f.name)
      WHEN 'date' THEN format($$(false, %s::int8, public.val_enc_data(to_char(w.%I, 'YYYYMMDD'), 9), w.%I IS NOT NULL)$$, f.req_id, f.name, f.name)
      WHEN 'ts'   THEN format('(false, %s::int8, public.val_enc_data((extract(epoch FROM w.%I))::int8::text, 4), w.%I IS NOT NULL)', f.req_id, f.name, f.name)
      WHEN 'bool' THEN format($$(false, %s::int8, public.val_enc_data(CASE WHEN w.%I THEN '1' ELSE '0' END, 11), w.%I IS NOT NULL)$$, f.req_id, f.name, f.name)
      WHEN 'str'  THEN format('(false, %s::int8, public.val_enc_text(w.%I), w.%I IS NOT NULL)', f.req_id, f.name, f.name)
      WHEN 'ref'  THEN format('(false, w.%I, public.val_enc_int(%s), w.%I IS NOT NULL)', f.name, f.req_id, f.name)
    END, ', ' ORDER BY f.pos)
  INTO rows_sql
  FROM public.bench_fields f WHERE f.kind <> 'txn';

  SELECT min(id), max(id) INTO lo, maxid FROM public.tx_wide;
  WHILE lo <= maxid LOOP
    hi := lo + chunk - 1;
    EXECUTE format($q$
      INSERT INTO tx.q (id, up, t, val)
      SELECT CASE WHEN v.isobj THEN w.id ELSE nextval('tx.q_id_seq') END,
             CASE WHEN v.isobj THEN 1 ELSE w.id END,
             v.t, v.val
      FROM public.tx_wide w
      CROSS JOIN LATERAL (VALUES (true, %s::int8, public.val_enc_text(w.tx_no), true), %s) v(isobj, t, val, ok)
      WHERE w.id BETWEEN %s AND %s AND v.ok
    $q$, tx_term, rows_sql, lo, hi);
    GET DIAGNOSTICS c = ROW_COUNT; total := total + c;
    lo := hi + 1;
  END LOOP;
  RETURN total;
END
$fn$;

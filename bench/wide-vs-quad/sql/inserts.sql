-- Скрипты одиночной вставки одной транзакции (pgbench): копия случайной существующей транзакции под новым номером.
--   wide: одна строка tx_wide;
--   q:    объект + все его значения (≈40 строк) одним оператором — одна «транзакция бизнеса» = один INSERT.
-- Чтение источника (по ключу) одинаково нагружает обе стороны.

CREATE SEQUENCE IF NOT EXISTS public.bench_ins_seq START 100000000000;

CREATE OR REPLACE FUNCTION public.bench_insert_script(side text) RETURNS text
LANGUAGE plpgsql STABLE AS
$fn$
DECLARE cols text;
BEGIN
  IF side = 'wide' THEN
    SELECT string_agg(quote_ident(name), ', ' ORDER BY pos) INTO cols FROM public.bench_fields WHERE kind <> 'txn';
    RETURN format(E'\\set src random(10000000001, 10000000000 + :n_rows)\n'
      || E'WITH n AS (SELECT nextval(''public.bench_ins_seq'') AS v)\n'
      || E'INSERT INTO public.tx_wide (id, tx_no, %1$s)\nSELECT n.v, ''TXI'' || n.v, %2$s FROM n, public.tx_wide s WHERE s.id = :src;\n',
      cols, (SELECT string_agg('s.' || quote_ident(name), ', ' ORDER BY pos) FROM public.bench_fields WHERE kind <> 'txn'));
  END IF;
  RETURN E'\\set src random(10000000001, 10000000000 + :n_rows)\n'
    || E'WITH n AS (SELECT nextval(''public.bench_ins_seq'') AS v)\n'
    || E'INSERT INTO tx.q (id, up, t, val)\n'
    || E'SELECT CASE WHEN s.id = :src THEN n.v ELSE nextval(''tx.q_id_seq'') END,\n'
    || E'       CASE WHEN s.id = :src THEN 1 ELSE n.v END, s.t,\n'
    || E'       CASE WHEN s.id = :src THEN public.val_enc_text(''TXI'' || n.v) ELSE s.val END\n'
    || E'FROM n, tx.q s WHERE s.id = :src OR s.up = :src;\n';
END
$fn$;

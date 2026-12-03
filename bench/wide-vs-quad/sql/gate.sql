-- Гейт корректности: q и tx_wide содержат одни и те же данные.
--
-- bench_expected(id)  — ожидаемый ответ GET /objects/{id} ядра (val + reqs) по строке tx_wide;
--                       scripts/gate_rest.sh сверяет его с настоящим ответом ядра.
-- bench_decode_check(n) — для n детерминированно выбранных транзакций декодирует значения из q
--                       и сравнивает с tx_wide; возвращает число расхождений по каждому полю
--                       (пустой объект = расхождений нет).

CREATE OR REPLACE FUNCTION public.bench_expected(p_id bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE AS
$fn$
DECLARE parts text; r jsonb;
BEGIN
  SELECT string_agg(
    CASE f.kind
      WHEN 'num'  THEN format($$CASE WHEN w.%1$I IS NOT NULL THEN jsonb_build_object(%2$L, jsonb_build_object('type','scalar','value', trim_scale(w.%1$I)::text)) ELSE '{}'::jsonb END$$, f.name, f.req_id)
      WHEN 'date' THEN format($$CASE WHEN w.%1$I IS NOT NULL THEN jsonb_build_object(%2$L, jsonb_build_object('type','scalar','value', to_char(w.%1$I, 'YYYYMMDD'))) ELSE '{}'::jsonb END$$, f.name, f.req_id)
      WHEN 'ts'   THEN format($$CASE WHEN w.%1$I IS NOT NULL THEN jsonb_build_object(%2$L, jsonb_build_object('type','scalar','value', extract(epoch FROM w.%1$I)::int8::text)) ELSE '{}'::jsonb END$$, f.name, f.req_id)
      WHEN 'bool' THEN format($$CASE WHEN w.%1$I IS NOT NULL THEN jsonb_build_object(%2$L, jsonb_build_object('type','scalar','value', CASE WHEN w.%1$I THEN '1' ELSE '0' END)) ELSE '{}'::jsonb END$$, f.name, f.req_id)
      WHEN 'str'  THEN format($$CASE WHEN w.%1$I IS NOT NULL THEN jsonb_build_object(%2$L, jsonb_build_object('type','scalar','value', w.%1$I)) ELSE '{}'::jsonb END$$, f.name, f.req_id)
      WHEN 'ref'  THEN format($$CASE WHEN w.%1$I IS NOT NULL THEN jsonb_build_object(%2$L, jsonb_build_object('type','ref','refs', jsonb_build_array(w.%1$I))) ELSE '{}'::jsonb END$$, f.name, f.req_id)
    END, ' || ' ORDER BY f.pos)
  INTO parts FROM public.bench_fields f WHERE f.kind <> 'txn';
  EXECUTE format('SELECT jsonb_build_object(''val'', w.tx_no, ''reqs'', %s) FROM public.tx_wide w WHERE w.id = $1', parts)
    INTO r USING p_id;
  RETURN r;
END
$fn$;

CREATE OR REPLACE FUNCTION public.bench_decode_check(sample_n int DEFAULT 2000) RETURNS jsonb
LANGUAGE plpgsql STABLE AS
$fn$
DECLARE cols text; r jsonb;
BEGIN
  SELECT string_agg(
    CASE f.kind
      WHEN 'num'  THEN format($$count(*) FILTER (WHERE (SELECT public.val_dec(val) FROM tx.q WHERE up = w.id AND t = %s) IS DISTINCT FROM w.%I) AS %I$$, f.req_id, f.name, f.name)
      WHEN 'date' THEN format($$count(*) FILTER (WHERE (SELECT public.val_date(val) FROM tx.q WHERE up = w.id AND t = %s) IS DISTINCT FROM w.%I) AS %I$$, f.req_id, f.name, f.name)
      WHEN 'ts'   THEN format($$count(*) FILTER (WHERE (SELECT public.val_ts(val) FROM tx.q WHERE up = w.id AND t = %s) IS DISTINCT FROM w.%I) AS %I$$, f.req_id, f.name, f.name)
      WHEN 'bool' THEN format($$count(*) FILTER (WHERE (SELECT public.val_int8(val) = 1 FROM tx.q WHERE up = w.id AND t = %s) IS DISTINCT FROM w.%I) AS %I$$, f.req_id, f.name, f.name)
      WHEN 'str'  THEN format($$count(*) FILTER (WHERE (SELECT public.val_text(val) FROM tx.q WHERE up = w.id AND t = %s) IS DISTINCT FROM w.%I) AS %I$$, f.req_id, f.name, f.name)
      WHEN 'ref'  THEN format($$count(*) FILTER (WHERE (SELECT t FROM tx.q WHERE up = w.id AND t >= 1000000000 AND val = public.val_enc_int(%s)) IS DISTINCT FROM w.%I) AS %I$$, f.req_id, f.name, f.name)
    END, ', ' ORDER BY f.pos)
  INTO cols FROM public.bench_fields f WHERE f.kind <> 'txn';
  EXECUTE format($q$
    SELECT to_jsonb(c) FROM (SELECT %s
    FROM (SELECT * FROM public.tx_wide ORDER BY hashint8(id) LIMIT %s) w) c$q$, cols, sample_n) INTO r;
  -- оставить только поля с расхождениями; имя объекта проверяется отдельно
  RETURN (SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) FROM jsonb_each(r) WHERE value::text <> '0');
END
$fn$;

-- Хранение «квартет» (одна таблица q) и SQL-кодек значений — извлечено из ядра p2n.
--
-- Источник: репозиторий ядра p2n, коммит 3eece538dd0ebbd8e0ea1ad758cf245d144da9e4 (main на 01.12.2026):
--   * DDL таблицы и индексов — node/src/db/schema.ts (createTenantTable, tvalIndexDdl),
--     частичный триграммный индекс — node/src/db/trgm.ts (trgmIndexDdl);
--   * функции кодека — node/sql/valcodec.sql (только те, что нужны для записи и поиска значений).
-- Публикуется только то, что нужно для хранения и поиска: DDL, индексы и SQL-кодек.
--
-- Арендатор (виртуальная база) называется tx, его таблица — "tx".q.
-- Файл идемпотентен: повторный запуск пересоздаёт недостающие индексы (run.sh использует это
-- после массовой загрузки).

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE SCHEMA IF NOT EXISTS tx;

-- ---------------------------------------------------------------------------
-- Кодек значений (node/sql/valcodec.sql). Тег класса в байте 0: 0x10 INT, 0x18 DEC, 0x30 STRING.
-- Порядок байтов (memcmp) совпадает с порядком значений, поэтому равенство и диапазон идут по btree.
-- Коллация "und-x-icu" (ICU) нужна для свёртки регистра строк — образ postgres:16 её содержит.
-- ---------------------------------------------------------------------------

-- Тег класса. Пустой bytea (неразобранное значение, вставка без
-- кодека) — NULL, а не ошибка get_byte: условие по тегу идёт по всем строкам.
CREATE OR REPLACE FUNCTION public.val_tag(v bytea) RETURNS int
AS $$ SELECT CASE WHEN length(v) = 0 THEN NULL ELSE get_byte(v, 0) END $$
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE;

-- Класс INT → int8. Сдвиг знакового бита обращается XOR-ом старшего байта;
-- старший байт берём знаковым и собираем умножением — без переполняющих
-- сдвигов (границы ±2^63 попадают в int8 точно).
CREATE OR REPLACE FUNCTION public.val_int8(v bytea) RETURNS int8
AS $$
  SELECT (((get_byte(v,1) # 128) - CASE WHEN (get_byte(v,1) # 128) >= 128 THEN 256 ELSE 0 END)::int8
            * 72057594037927936)          -- 2^56
        + (get_byte(v,2)::int8 * 281474976710656)  -- 2^48
        + (get_byte(v,3)::int8 * 1099511627776)    -- 2^40
        + (get_byte(v,4)::int8 * 4294967296)       -- 2^32
        + (get_byte(v,5)::int8 * 16777216)
        + (get_byte(v,6)::int8 * 65536)
        + (get_byte(v,7)::int8 * 256)
        + (get_byte(v,8)::int8)
$$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE;

-- text → байты DEC; NULL — не число. Принимает ',' и экспоненту (1e-7).
CREATE OR REPLACE FUNCTION public.val_enc_dec(s text) RETURNS bytea
AS $$
DECLARE m text[]; ip text; fp text; digits text; e int8; lead int; body text;
BEGIN
  m := regexp_match(s, '^\s*([-+]?)(\d*)(?:[.,](\d*))?(?:[eE]([-+]?\d+))?\s*$');
  IF m IS NULL THEN RETURN NULL; END IF;
  ip := COALESCE(m[2], ''); fp := COALESCE(m[3], '');
  IF ip = '' AND fp = '' THEN RETURN NULL; END IF;
  IF m[4] IS NOT NULL AND length(ltrim(m[4], '+-0')) > 10 THEN RETURN NULL; END IF;
  digits := ip || fp;
  e := length(ip) + COALESCE(m[4]::numeric, 0)::int8;
  lead := length(digits) - length(ltrim(digits, '0'));
  digits := rtrim(ltrim(digits, '0'), '0');
  IF digits = '' THEN RETURN decode('1880', 'hex'); END IF;
  e := e - lead;
  IF e > 2147483647 OR e < -2147483648 THEN RETURN NULL; END IF;
  body := encode(int4send((e::int4) # (-2147483647 - 1)), 'hex') || encode(convert_to(digits, 'UTF8'), 'hex');
  IF m[1] = '-' THEN
    RETURN decode('1840' || translate(body, '0123456789abcdef', 'fedcba9876543210') || 'ff', 'hex');
  END IF;
  RETURN decode('18c0' || body, 'hex');
END;
$$ LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE;

-- Байты DEC → numeric (произвольная точность в пределах numeric PostgreSQL:
-- 131072 цифр до запятой, 16383 после); иной класс — NULL.
CREATE OR REPLACE FUNCTION public.val_dec(v bytea) RETURNS numeric
AS $$
DECLARE sign int; body text; e int4; digits text; n int; t text;
BEGIN
  IF length(v) < 2 OR get_byte(v, 0) <> 24 THEN RETURN NULL; END IF;
  sign := get_byte(v, 1);
  IF sign = 128 THEN RETURN 0; END IF;
  IF sign = 192 THEN
    body := encode(substring(v FROM 3), 'hex');
  ELSIF sign = 64 THEN
    body := translate(encode(substring(v FROM 3 FOR length(v) - 3), 'hex'), '0123456789abcdef', 'fedcba9876543210');
  ELSE
    RETURN NULL;
  END IF;
  e := (('x' || left(body, 8))::bit(32)::int4) # (-2147483647 - 1);
  digits := convert_from(decode(substring(body FROM 9), 'hex'), 'UTF8');
  n := length(digits);
  IF e <= 0 THEN t := '0.' || repeat('0', -e) || digits;
  ELSIF e >= n THEN t := digits || repeat('0', e - n);
  ELSE t := left(digits, e) || '.' || substring(digits FROM e + 1);
  END IF;
  IF sign = 64 THEN t := '-' || t; END IF;
  RETURN t::numeric;
END;
$$ LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE;

-- Класс STRING → text (UTF-8 после тега).
-- CI-вариант (логин, #608): тег ⧺ fold ⧺ 0x00 ⧺ оригинал — отдаётся оригинал
-- (как decodeBytea в core/valstore.ts). Чужой класс (INT, GEO…) — NULL, а не
-- ошибка UTF-8: ILIKE по val_text(val) идёт и по строкам не-строкового класса.
-- Пустой bytea (вставка без кодека) — пустая строка.
CREATE OR REPLACE FUNCTION public.val_text(v bytea) RETURNS text
AS $$
  SELECT CASE
    WHEN length(v) = 0 THEN ''
    WHEN get_byte(v, 0) <> 48 THEN NULL -- 0x30 STRING
    WHEN position(decode('00', 'hex') IN v) > 0
      THEN convert_from(substring(v from position(decode('00', 'hex') IN v) + 1), 'UTF8')
    ELSE convert_from(substring(v from 2), 'UTF8')
  END
$$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE;

-- int8 → класс INT: тег 0x10 ⧺ int64 BE со сдвигом знакового бита
-- (XOR с -2^63) — как encodeInt.
CREATE OR REPLACE FUNCTION public.val_enc_int(n int8) RETURNS bytea
AS $$ SELECT decode('10', 'hex') || int8send(n # (-9223372036854775807 - 1)) $$
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE;

-- text → класс STRING байт в байт: тег 0x30 ⧺ UTF-8 — как encodeString. Только
-- для секретов (PWD: хеш пароля, token, xsrf — решение 4 #608).
CREATE OR REPLACE FUNCTION public.val_enc_raw(s text) RETURNS bytea
AS $$ SELECT decode('30', 'hex') || convert_to(s, 'UTF8') $$
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE;

-- text → класс STRING без учёта регистра (#625: так хранятся ВСЕ строки, кроме
-- секретов): тег ⧺ fold(UTF-8) ⧺ 0x00 ⧺ оригинал(UTF-8) — как encodeStringCi
-- (протокол 2026-09-19-val-index-prefix.md, п.3). Пустая строка — голый тег.
-- fold = lower(s COLLATE "und-x-icu"): ICU root-локали, а не LC_CTYPE базы —
-- байт в байт как toLowerCase() Node (parity-тест test/valcodec-enc-db.test.ts,
-- в т.ч. на базе с LC_CTYPE=C). Без коллации ядро не стартует (db/functions.ts).
CREATE OR REPLACE FUNCTION public.val_enc_text(s text) RETURNS bytea
AS $$
  SELECT CASE WHEN s = '' THEN decode('30', 'hex')
              ELSE decode('30', 'hex') || convert_to(lower(s COLLATE "und-x-icu"), 'UTF8')
                || decode('00', 'hex') || convert_to(s, 'UTF8') END
$$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE;

-- Данные: каноническая текстовая форма → val-байты по базовому типу — зеркало
-- ValStore.bindData (core/valstore.ts) и encodeByBaseType. Нормализация (разбор
-- дат, хеш PWD, SIZE) уже сделана в Node, здесь — только канонические формы:
-- DATE `YYYYMMDD`, DATETIME unix-секунды с дробью до 6 знаков (µs-шкала),
-- NUMBER — десятичное произвольной
-- точности, класс DEC (val_enc_dec; округление по SIZE уже сделано в Node;
-- базового типа FLOAT в ядре нет — #689/#695),
-- BOOLEAN — список истинных toBoolean, TERM — целое как ссылка
-- (не-целое — STRING). UUID (16) — канон в нижнем регистре, не-uuid → NULL
-- (#436: прежде 16 звался REPORT_COLUMN и был вторым ссылочным типом).
-- Остальное (и неизвестный тип) — STRING.
-- Неразборное или вне int64 — NULL: вызывающая функция отвечает err_invalid_val
-- (в bindData это 400), а в сравнении NULL просто ничего не находит.
CREATE OR REPLACE FUNCTION public.val_enc_data(s text, base int8) RETURNS bytea
AS $$
DECLARE m text[]; n numeric; y int; frac text; d date; uu text;
BEGIN
  CASE base
  WHEN 9 THEN -- DATE: полночь UTC дня в µs; месяц/день переливаются, как Date.UTC
    m := regexp_match(s, '^\s*(\d{4})(\d{2})(\d{2})\s*$');
    IF m IS NULL THEN RETURN NULL; END IF;
    y := m[1]::int;
    IF y < 100 THEN y := y + 1900; END IF; -- Date.UTC: годы 0..99 → 1900..1999
    d := (make_date(y, 1, 1) + make_interval(months => m[2]::int - 1))::date + (m[3]::int - 1);
    RETURN public.val_enc_int((d - date '1970-01-01')::int8 * 86400000000);
  WHEN 4 THEN -- DATETIME: unix-секунды с дробью до 6 знаков → µs; больше 6 — NULL
    IF s !~ '^\s*-?\d+(\.\d{1,6})?\s*$' THEN RETURN NULL; END IF;
    n := trim(s)::numeric * 1000000;
  WHEN 13 THEN -- NUMBER: класс DEC, произвольная точность (#695)
    RETURN public.val_enc_dec(s);
  WHEN 11 THEN -- BOOLEAN
    RETURN public.val_enc_int(CASE WHEN lower(trim(s) COLLATE "und-x-icu") IN ('1', 'true', 'yes', 'y', 'да', 'on') THEN 1 ELSE 0 END);
  WHEN 6 THEN -- PWD: секрет (хеш уже посчитан в Node) — байт в байт
    RETURN public.val_enc_raw(s);
  WHEN 5 THEN -- TERM: номер термина/поля — INT как ссылка
    -- (#608, решение 1; элемент гранта t=116 — #646); не-целое — STRING
    IF s !~ '^\s*-?\d+\s*$' THEN RETURN public.val_enc_text(s); END IF;
    n := trim(s)::numeric;
    IF n < -9223372036854775808 OR n > 9223372036854775807 THEN RETURN public.val_enc_text(s); END IF;
  WHEN 16 THEN -- UUID (#436): канон в нижнем регистре, не-uuid → NULL
    -- Зеркало `core/convert.normalizeUuid`: принимаются канон в любом регистре,
    -- `{…}`, `urn:uuid:` и 32 hex без дефисов — и сводятся к ОДНОЙ записи,
    -- иначе один uuid в двух формах лёг бы разными байтами. Спецзначения
    -- `[UUID]` здесь нет: генерация идёт в Node до записи, а этот кодер
    -- собирает литералы по уже сохранённым значениям.
    uu := lower(trim(s));
    -- пустое — очистка поля, как `normalizeUuid('')` → '' (не ошибка)
    IF uu = '' THEN RETURN public.val_enc_text(''); END IF;
    IF uu LIKE 'urn:uuid:%' THEN uu := substr(uu, 10); END IF;
    IF uu LIKE '{%}' THEN uu := substr(uu, 2, length(uu) - 2); END IF;
    IF uu ~ '^[0-9a-f]{32}$' THEN
      uu := substr(uu, 1, 8) || '-' || substr(uu, 9, 4) || '-' || substr(uu, 13, 4) || '-'
         || substr(uu, 17, 4) || '-' || substr(uu, 21, 12);
    END IF;
    IF uu !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
    RETURN public.val_enc_text(uu);
  ELSE
    RETURN public.val_enc_text(s);
  END CASE;
  IF n < -9223372036854775808 OR n > 9223372036854775807 THEN RETURN NULL; END IF;
  RETURN public.val_enc_int(n::int8);
END;
$$ LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE;

-- Дата (полночь UTC, µs) → date. Значения DATE — точные кратные суток,
-- целочисленное деление здесь равно floor и для дат до 1970.
CREATE OR REPLACE FUNCTION public.val_date(v bytea) RETURNS date
AS $$
  SELECT (date 'epoch' + (public.val_int8(v) / 86400000000)::int)
$$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE;

-- Момент (DATETIME, UTC epoch µs) → timestamptz. Целочисленно — без потери
-- точности float8 на далёких датах.
CREATE OR REPLACE FUNCTION public.val_ts(v bytea) RETURNS timestamptz
AS $$
  SELECT timestamptz 'epoch'
       + (public.val_int8(v) / 1000000) * interval '1 second'
       + (public.val_int8(v) % 1000000) * interval '1 microsecond'
$$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE;

-- ---------------------------------------------------------------------------
-- Таблица и индексы (node/src/db/schema.ts, node/src/db/trgm.ts)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "tx".q (
  id  bigserial PRIMARY KEY,
  up  int8 NOT NULL,
  t   int8 NOT NULL,
  val bytea NULL
);

-- btree по значению: тип реквизита + первые 512 байт val
CREATE INDEX IF NOT EXISTS "tx_tval_idx" ON "tx".q (t, substring(val FOR 512));
-- обход «родитель + тип»
CREATE INDEX IF NOT EXISTS "tx_upt_idx" ON "tx".q (up, t);
-- поиск подстрокой: частичный триграммный GIN по тексту строковых значений
CREATE INDEX IF NOT EXISTS "tx_val_trgm_idx" ON "tx".q
  USING gin ((val_text(val) COLLATE "und-x-icu") gin_trgm_ops)
  WHERE substring(val FOR 1) = '\x30'::bytea;

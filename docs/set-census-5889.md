# Перепись SET- и EXECUTE-запросов по базам (issue #5889)

Скрипт: `docs/scripts/set-census-5889.js` (только SELECT, один ssh-сеанс, последовательно, пауза при load average ≥ 4).
Тексты определений запросов в отчёт не выводятся — только признаки классов, база и id запроса.

## Охват

| Сервер | Снято | Схемы | Баз (таблиц EAV) | Баз с запросами | Запросов всего | Баз с SET/EXECUTE-запросами | SET/EXECUTE-запросов | Ошибок чтения |
|---|---|---|---|---|---|---|---|---|
| 92.242.60.37 (ideav.ru) | 2026-12-03 08:55 UTC | forthcrm_b, ideav | 313 | 312 | 3401 | 28 | 121 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | 2026-12-03 09:02 UTC | forthcrm_a, forthcrm_b, forthcrm_i, forthcrm_integral, forthcrm_m, isboxon1_a, isboxon1_cb, isboxon1_clip, isboxon1_hrl, isboxon1_i | 5189 | 5152 | 24714 | 158 | 911 | 0 |

## Агрегаты по классам

Число запросов (число баз). Один запрос попадает в несколько классов.

| Класс | 92.242.60.37 (ideav.ru) | 83.166.245.173 (integram.io, ideav.online) | Всего |
|---|---|---|---|
| есть SET | 121 (28) | 757 (156) | 878 (184) |
| EXECUTE | 9 (2) | 364 (31) | 373 (33) |
| SET на главной колонке главной таблицы | 18 (13) | 72 (54) | 90 (67) |
| SET только на реквизитах главной таблицы | 64 (25) | 238 (89) | 302 (114) |
| SET на главной колонке подчинённой таблицы (создание уже работает) | 34 (5) | 196 (48) | 230 (53) |
| SET на главной колонке связанной таблицы (JOIN по ссылке) | 9 (9) | 18 (9) | 27 (18) |
| — главная ссылается на связанную | 0 (0) | 4 (3) | 4 (3) |
| — связанная ссылается на главную | 0 (0) | 12 (8) | 12 (8) |
| — связь через другую таблицу | 9 (9) | 9 (6) | 18 (15) |
| несколько ссылок между главной и связанной (#5058) | 0 (0) | 6 (5) | 6 (5) |
| SET на реквизите связанной/подчинённой таблицы | 37 (4) | 416 (87) | 453 (91) |
| SET текстом на колонку-ссылку (поиск/создание по значению) | 21 (12) | 45 (34) | 66 (46) |
| SET выражением на колонку-ссылку | 28 (12) | 133 (63) | 161 (75) |
| NULL-литерал в выражении SET | 0 (0) | 3 (1) | 3 (1) |
| NULL в выражении SET (литерал или колонка строки при нескольких таблицах) | 35 (6) | 375 (73) | 410 (79) |
| значение главной колонки берётся из строки выборки | 4 (3) | 17 (17) | 21 (20) |
| SET на вычисляемой колонке | 0 (0) | 11 (7) | 11 (7) |
| FROM задан вручную (REP_JOIN) | 0 (0) | 18 (8) | 18 (8) |
| гость имеет грант на запрос | 0 (0) | 65 (15) | 65 (15) |
| EXECUTE + гостевой грант | 0 (0) | 6 (4) | 6 (4) |
| вызывается действием колонки-кнопки | 5 (1) | 0 (0) | 5 (1) |
| ЗАТРОНЕТ: пустая выборка создаст запись | 18 (13) | 72 (54) | 90 (67) |
| ЗАТРОНЕТ: создание в связанной таблице | 9 (9) | 18 (9) | 27 (18) |
| ЗАТРОНЕТ фича (любое из двух) | 18 (13) | 86 (59) | 104 (72) |

## Затронет фича

Признаки: **П** — пустая выборка создаст запись в главной таблице; **С** — создание в связанной таблице;
**E** — EXECUTE; **Т** — вызывается колонкой-кнопкой; **N** — NULL в выражении;
**R** — значение главной колонки из строки выборки (при пустой выборке будет NULL); **Ссыл** — SET текстом на колонку-ссылку; **J** — REP_JOIN; **2** — неоднозначная ссылка.

### 92.242.60.37 (ideav.ru) — 18 запросов

| База | id запроса | Признаки |
|---|---|---|
| forthcrm_b.my | 2290 | П N R |
| forthcrm_b.my | 22985 | П |
| forthcrm_b.upsound | 8544386 | П N R |
| forthcrm_b.upsound | 58074452 | П |
| ideav.ateh | 79520 | П С |
| ideav.ateh_1101 | 79520 | П С |
| ideav.ateh_1108 | 79520 | П С |
| ideav.ateh_1113 | 79520 | П С |
| ideav.ateh_1123 | 79520 | П С |
| ideav.ateh1 | 79520 | П С |
| ideav.ateh1_1101 | 79520 | П С |
| ideav.ateh1_1113 | 79520 | П С |
| ideav.ateh1_1123 | 79520 | П С |
| ideav.my | 22985 | П |
| ideav.my | 236592 | П |
| ideav.timepad | 530 | П E Т R |
| ideav.timepad | 915 | П E Т |
| ideav.timepad | 921 | П E Т R |

### 83.166.245.173 (integram.io, ideav.online) — 86 запросов

| База | id запроса | Признаки |
|---|---|---|
| forthcrm_b.almitragu | 18719 | П |
| forthcrm_b.b3 | 184274 | П |
| forthcrm_b.b4 | 184274 | П |
| forthcrm_b.b5 | 184274 | П |
| forthcrm_b.b6 | 184274 | П |
| forthcrm_b.base120 | 19556 | П R |
| forthcrm_b.base120 | 21002 | П |
| forthcrm_b.bip | 103089 | С N Ссыл |
| forthcrm_b.brizya9 | 54351 | П |
| forthcrm_b.btest | 184274 | П |
| forthcrm_b.cividdr | 19471 | П |
| forthcrm_b.dmitydemyanov1 | 19117 | П |
| forthcrm_b.dronedoc2024 | 242035 | П |
| forthcrm_b.enjoytest | 19338 | П |
| forthcrm_b.g10427 | 19416 | П |
| forthcrm_b.g11628 | 31454 | П R |
| forthcrm_b.hrlink | 7163 | П С 2 |
| forthcrm_b.hrlink | 7184 | П |
| forthcrm_b.hrlink | 7428 | П С 2 |
| forthcrm_b.ipkvitov | 20291 | П R |
| forthcrm_b.julia100993 | 391 | С |
| forthcrm_b.khristovd14 | 576 | П |
| forthcrm_b.koluband | 19748 | П J |
| forthcrm_b.m3 | 2290 | П N R |
| forthcrm_b.m3 | 22985 | П |
| forthcrm_b.magnet | 72368300 | П |
| forthcrm_b.magnet | 104998827 | П |
| forthcrm_b.my | 2290 | П N R |
| forthcrm_b.my | 22985 | П |
| forthcrm_b.my1 | 2290 | П N R |
| forthcrm_b.my1 | 22985 | П |
| forthcrm_b.nadyborovez | 14173 | П |
| forthcrm_b.nata1 | 19869 | П |
| forthcrm_b.nedorogokupila | 390465 | П |
| forthcrm_b.potok4hr | 38477 | П |
| forthcrm_b.potok4hr | 38757 | П |
| forthcrm_b.spv48 | 19590 | П |
| forthcrm_b.spv48 | 19651 | П |
| forthcrm_b.spv48 | 19827 | П |
| forthcrm_b.telerific | 19419 | П |
| forthcrm_b.tyutyukinpasca | 19760 | П |
| forthcrm_b.upsound | 8544386 | П N R |
| forthcrm_b.upsound | 58074452 | П |
| forthcrm_b.valde200087 | 66319 | П |
| isboxon1_a.apit | 48020 | П |
| isboxon1_a.crm_dronedoc | 360594 | П R |
| isboxon1_a.dmitryblinov101 | 19447 | П R |
| isboxon1_a.gbt | 480351 | П R |
| isboxon1_a.gbt | 659184 | П |
| isboxon1_a.gbt2 | 480351 | П R |
| isboxon1_a.gbt2 | 659184 | П |
| isboxon1_a.h1 | 5272 | П С 2 |
| isboxon1_a.hrlink | 6900 | П С 2 |
| isboxon1_a.my | 2290 | П N R |
| isboxon1_a.my | 22985 | П |
| isboxon1_a.orbits | 1756 | С |
| isboxon1_a.orbits | 2090 | С |
| isboxon1_a.orbits | 2123 | С |
| isboxon1_a.orbity | 1756 | С |
| isboxon1_a.orbity | 2090 | С |
| isboxon1_a.orbity | 2123 | С |
| isboxon1_a.psu | 142921 | П E |
| isboxon1_a.t2ruslan | 860 | П |
| isboxon1_a.tpl | 48020 | П |
| isboxon1_cb.my | 2290 | П N R |
| isboxon1_clip.alex | 18115 | П |
| isboxon1_clip.crm_dronedoc | 360594 | П R |
| isboxon1_clip.t2 | 1344 | П |
| isboxon1_clip.t2ruslan | 52057 | С E |
| isboxon1_clip.t2ruslan | 114292 | С E N |
| isboxon1_clip.t2ruslan | 132968 | С E N |
| isboxon1_clip.t2ruslan | 142492 | П E |
| isboxon1_clip.t2ruslan | 175394 | П |
| isboxon1_clip.t2ruslan1 | 860 | П |
| isboxon1_clip.tgruslan | 52057 | С E |
| isboxon1_clip.tgruslan | 114292 | С E N |
| isboxon1_clip.tgruslan | 132968 | С E N |
| isboxon1_hrl.m1 | 2290 | П N R |
| isboxon1_hrl.m1 | 22985 | П |
| isboxon1_hrl.my | 2290 | П N R |
| isboxon1_hrl.my | 22985 | П |
| isboxon1_hrl.my_bad | 2290 | П N R |
| isboxon1_hrl.my_bad | 22985 | П |
| isboxon1_i.mp | 832 | П |
| isboxon1_i.p | 832 | П |
| isboxon1_i.ph | 832 | П |

## Метод

- База — таблица с колонками `id, up, t, val, ord` в схеме MySQL сервера. Запрос — запись `t=22`; колонка — строка `t=28` под ним (`val` — id колонки схемы); SET — атрибут колонки `t=132` с непустым значением; EXECUTE — параметр запроса, тип которого называется `EXECUTE` (как `rep_params` в `index.php:4903`), значение не `-1`.
- Главная таблица — таблица первой колонки по `ord` (`index.php:5155`). Связь таблицы колонки с главной: подчинённая — реквизит главной с типом-таблицей; «главная → связанная» и «связанная → главная» — реквизит-ссылка (тип с пустым `val`, `t` = таблица) в одну или другую сторону; иначе — связь через третью таблицу.
- «Затронет: пустая выборка» — SET на главной колонке главной таблицы: при нуле строк фича создаст запись. «Затронет: связанная» — SET на главной колонке связанной (не подчинённой) таблицы: сегодня создаётся одна запись `up=1` без ссылки, после фичи — запись на каждую исходную со ссылкой.
- NULL в выражении и ссылки на колонки строки — эвристика по тексту SET: литерал `NULL` (не `IS NULL`) или `NULLIF`; ссылка на колонку — `[Имя]` кроме встроенных (`BuiltIn`, `index.php:4306`), голый идентификатор вне кавычек, не слово SQL и не функция.
- Гость — пользователь `guest` с ролью `guest`; грант на запрос — по порядку `Check_Grant(id,0,"READ")`: на сам запрос, иначе на тип 22, иначе глобальный (1); маски не учитываются.
- Колонка-кнопка — `"query"` в модификаторе реквизита (`attrs.action.query`, docs/kb/button-columns.md), сравнение по id или имени запроса.
- Не видны: вызовы запросов из шаблонов и JS рабочих мест (кнопки PRESS в браузере, `report/…?confirmed` из своих страниц), значения по умолчанию и маски, ссылающиеся на запрос.

## Записи без входящих ссылок в связанных таблицах

Таблицы, куда пишут SET на главной колонке связанной таблицы: записи верхнего уровня (`up=1`) без входящих ссылок — то, что оставляет сегодняшнее создание «одна запись без ссылки». Сирота здесь — не обязательно след запроса: такие записи создают и руками.

| Сервер | База | Таблица (id) | Записей up=1 | Из них без входящих ссылок |
|---|---|---|---|---|
| 92.242.60.37 (ideav.ru) | ideav.ateh | 1077 | 0 | 0 |
| 92.242.60.37 (ideav.ru) | ideav.ateh1 | 1077 | 0 | 0 |
| 92.242.60.37 (ideav.ru) | ideav.ateh_1101 | 1077 | 0 | 0 |
| 92.242.60.37 (ideav.ru) | ideav.ateh1_1101 | 1077 | 0 | 0 |
| 92.242.60.37 (ideav.ru) | ideav.ateh_1108 | 1077 | 0 | 0 |
| 92.242.60.37 (ideav.ru) | ideav.ateh_1113 | 1077 | 0 | 0 |
| 92.242.60.37 (ideav.ru) | ideav.ateh1_1113 | 1077 | 0 | 0 |
| 92.242.60.37 (ideav.ru) | ideav.ateh_1123 | 1077 | 0 | 0 |
| 92.242.60.37 (ideav.ru) | ideav.ateh1_1123 | 1077 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | forthcrm_b.bip | 87080 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | forthcrm_b.hrlink | 407 | 261 | 213 |
| 83.166.245.173 (integram.io, ideav.online) | forthcrm_b.hrlink | 606 | 118 | 118 |
| 83.166.245.173 (integram.io, ideav.online) | forthcrm_b.hrlink | 1758 | 37 | 37 |
| 83.166.245.173 (integram.io, ideav.online) | forthcrm_b.hrlink | 434 | 8 | 1 |
| 83.166.245.173 (integram.io, ideav.online) | forthcrm_b.hrlink | 401 | 15 | 1 |
| 83.166.245.173 (integram.io, ideav.online) | forthcrm_b.hrlink | 314 | 139 | 82 |
| 83.166.245.173 (integram.io, ideav.online) | forthcrm_b.julia100993 | 316 | 1 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.h1 | 314 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.h1 | 1758 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.h1 | 434 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.h1 | 401 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.h1 | 606 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.hrlink | 314 | 109 | 84 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.hrlink | 606 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.hrlink | 434 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.hrlink | 401 | 1 | 1 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.hrlink | 1758 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.orbits | 706 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.orbits | 2026 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.orbity | 706 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_a.orbity | 2026 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_clip.t2ruslan | 94455 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_clip.t2ruslan | 114290 | 2 | 2 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_clip.t2ruslan | 114088 | 67 | 67 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_clip.tgruslan | 94455 | 0 | 0 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_clip.tgruslan | 114290 | 2 | 2 |
| 83.166.245.173 (integram.io, ideav.online) | isboxon1_clip.tgruslan | 114088 | 67 | 67 |


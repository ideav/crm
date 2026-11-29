// Производство этикетки (Фаза 2 atex): модель данных (ideav/crm#5301, шаг 1 состава решения).
//
// Общий модуль для рабочих мест обоих производств. Отвечает на три вопроса:
//   1. какие таблицы и реквизиты у производства «этикетка» и какие у них id в текущей
//      базе — имена резолвятся из `GET /{db}/metadata`, id в коде не хранятся
//      (docs/atex_phase2_solution_composition.md §7);
//   2. к какому производству относится позиция заказа — реквизит «Вид продукции»
//      «Заказанного количества» (1076): `рулон` или `этикетка`, пусто = `рулон`
//      (позиции, заведённые до Фазы 2). Позиция `этикетка` не попадает в планирование
//      резок Фазы 1, позиция `рулон` — в планирование высечки (§1.3 состава);
//   3. сколько пробега у ножа и каков его ресурс: пробег — накопленные обороты вырубки, сумма движений «Движения
//      пробега» (вырубка + «начальный остаток»; остаток у ножа один, повторный импорт его
//      перезаписывает); ресурс — у марки ножа (справочник «Марка ножа»), без марки —
//      ресурс по умолчанию из настройки (docs/atex_phase2_solution_composition.md §1.1);
//   4. согласован ли раппорт: раппорт — свойство вала (зубья × 3.175 мм), у ножа своего
//      раппорта нет, раппорт ножа из базы 1С сверяется с раппортом его вала;
//   5. что написано в «Типе ножей» выгрузки 1С: «85 х 38 (80)» — этикетка 85×38 мм,
//      втулка 80 мм; «18 х 18 (80)15 ручъев» — ещё и число ручьёв; «D х 40 (76)» —
//      круглая этикетка диаметром 40 мм;
//   6. какой нож у позиции заказа этикетки, какая у неё минимальная партия и нужно ли
//      подтверждение ИТС (ставится вручную, #5318; ideav/crm#5324; правила — docs/atex_phase2_labels_tz.md §5.1).
//
// Структура таблиц описана в docs/atex_phase2_schema.json (накат —
// docs/scripts/apply_label_schema_5301.py); конфигурация ниже называет те же имена,
// это сверяет experiments/atex-p2-step1-model.test.js.

(function(root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.AtexLabelProduction = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
    'use strict';

    var PRODUCT_KIND = { ROLL: 'рулон', LABEL: 'этикетка' };

    // Колонка вида продукции в отчётах позиций (`positions_list`, `label_positions`).
    var PRODUCT_KIND_COLUMNS = ['product_kind', 'position_product_kind'];

    // Набор таблиц производства: ключ → { name, reqs: { ключ: имя колонки } }.
    // Имя колонки — псевдоним реквизита или имя его типа (для ссылки без псевдонима —
    // имя таблицы-цели), как их отдаёт /metadata.
    var PRODUCTION_CONFIGS = {};
    PRODUCTION_CONFIGS[PRODUCT_KIND.LABEL] = {
        tables: {
            order: { name: 'Заказ', reqs: {} },
            position: { name: 'Заказанное количество', reqs: {
                productKind: 'Вид продукции',
                material: 'Сырьё этикетки',
                labelWidth: 'Ширина этикетки, мм',
                labelLength: 'Длина этикетки, мм',
                labelsPerRoll: 'Этикеток в рулоне',
                knifeType: 'Тип ножей',
                sleeveWidth: 'Ширина втулки, мм',
                supply: 'Обеспечение этикетки',
                // Рабочее место «Заказы этикетки» (ideav/crm#5324): ручьёв в рулоне заказа,
                // подобранный нож и как он выбран (DIE_PICK), минимальная партия, ИТС.
                orderStreams: 'Ручьёв в заказе',
                die: 'Нож',
                diePick: 'Подбор ножа',
                minBatch: 'Мин. партия, шт',
                itsNeeded: 'Нужно подтверждение ИТС',
                itsConfirmed: 'Подтверждено ИТС',
                // Расчётное (дробное) число мастер-рулонов позиции (ideav/crm#5551): метраж вырубки / длина МР.
                mrCalc: 'Мастер-рулонов расчётное',
                // Ручная отметка менеджера: под позицию нужно заказать новый нож (#5569) — держит позицию.
                dieToOrder: 'Нужно заказать нож'
            }, optionalReqs: ['dieToOrder'] },
            sleeveTask: { name: 'Задача на втулки', reqs: {} },
            productKind: { name: 'Вид продукции', reqs: {} },
            dieState: { name: 'Состояние ножа', reqs: { selectable: 'Нож подбирается' } },
            dieEventType: { name: 'Тип события высечки', reqs: {} },
            runKind: { name: 'Вид движения пробега', reqs: {} },
            // Ресурс ножа — пробег, после которого нож перестаёт до конца пробивать
            // этикетку и идёт в утилизацию. Определяется маркой (сталь, покрытие, закалка).
            dieBrand: { name: 'Марка ножа', reqs: { resource: 'Ресурс, об' } },
            materialBase: { name: 'Основа сырья', reqs: {} },
            material: { name: 'Сырьё этикетки', reqs: {
                base: 'Основа',
                glue: 'Клей',
                linerType: 'Тип подложки',
                linerThickness: 'Толщина подложки, мкм',
                jumboWidth: 'Ширина джамбо, мм',
                jumboLength: 'Длина джамбо, м'
            } },
            jumboBatch: { name: 'Партия джамбо', reqs: {
                material: 'Сырьё этикетки',
                arrived: 'Дата прихода',
                width: 'Ширина факт, мм',
                length: 'Длина факт, м',
                rest: 'Остаток, м',
                warehouse: 'Склад'
            } },
            cylinder: { name: 'Вал', reqs: {
                repeat: 'Раппорт, мм'
            } },
            machine: { name: 'Станок высечки', reqs: {
                status: 'Статус станка высечки',
                // Совместимость вала со станком хранится только здесь: станков мало, валов
                // десятки и сотни. Пустой список — на станок встаёт любой вал.
                cylinders: 'Допустимые валы',
                stopMaterials: 'Стоп-лист сырья',
                packPlace: 'Упаковочное место'
            } },
            // Параметры ножа (размер, ручьи, вал, основа, форматы…) — у его типа: ножи одного
            // типа взаимозаменяемы. У самого ножа — только то, что у каждого экземпляра своё.
            dieType: { name: 'Тип ножа', reqs: {
                labelWidth: 'Ширина этикетки, мм',
                labelLength: 'Длина этикетки, мм',
                streams: 'Ручьёв',
                labelsPerRepeat: ['Ручьев / (этикеток) на раппорте', 'Этикеток на раппорте'],
                labelGap: 'М/э расстояние, мм',
                streamGap: 'Между ручьями, мм',
                edge: 'Ширина кромки, мм',
                cylinder: 'Вал',
                base: 'Основа сырья',
                minFormat: 'Минимальный формат, мм',
                optFormat: 'Оптимальный формат, мм',
                usedFormat: 'Исп. формат, мм',
                sleeveWidth: 'Ширина втулки, мм',
                angle: 'Угол заточки',
                code: 'Код 1С',
                // Фактическая длина этикетки (#5551): по ней проверяется, помещается ли раппорт.
                actualLength: 'Длина этикетки факт, мм'
            }, optionalReqs: ['actualLength'] },
            die: { name: 'Нож', reqs: {
                delivered: 'Дата поставки',
                type: 'Тип ножа',
                height: 'Высота ножа, мкм',
                brand: 'Марка ножа',
                state: 'Состояние ножа',
                runs: 'Движение пробега'
            } },
            dieRun: { name: 'Движение пробега', reqs: {
                job: 'Задание высечки',
                revs: 'Обороты пробега',
                kind: 'Вид движения пробега',
                operator: 'Оператор'
            } },
            jumboJob: { name: 'Задание первичной резки', reqs: {
                jumboBatch: 'Партия джамбо',
                duration: 'Длительность, минут',
                status: 'Статус задания этикетки',
                edgeWaste: 'Отход кромки, мм',
                strips: 'Полоса раскроя'
            } },
            jumboStrip: { name: 'Полоса раскроя', reqs: {
                count: 'Количество полос',
                purpose: 'Назначение полосы'
            } },
            masterRoll: { name: 'Мастер-рулон', reqs: {
                format: 'Формат, мм',
                length: 'Длина, м',
                material: 'Сырьё этикетки',
                jumboJob: 'Задание первичной резки',
                rest: 'Остаток, м',
                status: 'Статус мастер-рулона',
                warehouse: 'Склад'
            } },
            dieJob: { name: 'Задание высечки', reqs: {
                position: 'Позиция заказа',
                die: 'Нож',
                cylinder: 'Вал',
                machine: 'Станок высечки',
                masterRoll: 'Мастер-рулон',
                pullsPlan: 'Съёмов план',
                pullsFact: 'Съёмов факт',
                footage: 'Метраж, м',
                duration: 'Длительность, минут',
                setup: 'Наладка, мин',
                status: 'Статус задания этикетки'
            } },
            // Самостоятельная таблица, как «Событие смены» Фазы 1 (1082): события смены станка
            // («Начало смены»/«Конец смены») пишутся без задания (#5330).
            dieEvent: { name: 'Событие смены высечки', reqs: {
                type: 'Тип события высечки',
                operator: 'Оператор',
                photo: 'Фото брака',
                notes: 'Примечание',
                job: 'Задание высечки',
                machine: 'Станок высечки',
                setupMinutes: 'Длительность наладки, мин'
            } },
            labelSupply: { name: 'Обеспечение этикетки', reqs: {
                job: 'Задание высечки',
                finishedBatch: 'Партия ГП этикетки'
            } },
            finishedBatch: { name: 'Партия ГП этикетки', reqs: {
                job: 'Задание высечки',
                qty: 'Количество',
                size: 'Типоразмер',
                packStatus: 'Статус упаковки',
                warehouse: 'Склад'
            } }
        }
    };

    function norm(s) {
        return String(s == null ? '' : s).trim().toLowerCase();
    }

    // Псевдоним реквизита/таблицы: `alias`, `field_attrs.alias` или `attrs` (JSON).
    function aliasOf(entry) {
        if (!entry) return '';
        if (entry.alias != null && entry.alias !== '') return String(entry.alias);
        if (entry.field_attrs && entry.field_attrs.alias != null) return String(entry.field_attrs.alias);
        if (entry.attrs) {
            try {
                var attrs = typeof entry.attrs === 'string' ? JSON.parse(entry.attrs) : entry.attrs;
                if (attrs && attrs.alias != null) return String(attrs.alias);
            } catch (e) { /* attrs — не JSON: псевдонима нет */ }
        }
        return '';
    }

    // Сущность из списка по имени: сначала по псевдониму, затем по имени типа (`val`).
    // Псевдоним первым — у ссылки `val` равен имени таблицы-цели, и две ссылки с разными
    // псевдонимами различаются только им.
    function findByName(list, name) {
        var target = norm(name);
        if (target === '') return null;
        var arr = Array.isArray(list) ? list : [];
        for (var i = 0; i < arr.length; i++) if (norm(aliasOf(arr[i])) === target) return arr[i];
        for (var j = 0; j < arr.length; j++) if (norm(arr[j] && arr[j].val) === target) return arr[j];
        return null;
    }

    // Таблицы и реквизиты производства `kind` по метаданным базы.
    // → { ok, tables: { ключ: { id, name, reqs: { ключ: id } } }, missing: [имена] }.
    // Не найденная таблица в `tables` не попадает; не найденный реквизит — в `reqs`;
    // и то и другое называется в `missing` («Таблица» / «Таблица → колонка»).
    function resolveProductionTables(metadata, kind) {
        var cfg = PRODUCTION_CONFIGS[kind];
        if (!cfg) return { ok: false, tables: {}, missing: ['конфигурация производства «' + kind + '»'] };
        var meta = Array.isArray(metadata) ? metadata : (metadata == null ? [] : [metadata]);
        var tables = {};
        var missing = [];
        Object.keys(cfg.tables).forEach(function(key) {
            var spec = cfg.tables[key];
            var table = findByName(meta, spec.name);
            if (!table) { missing.push(spec.name); return; }
            var reqs = {};
            Object.keys(spec.reqs).forEach(function(rk) {
                // Имя колонки — строка или список прежних/новых имён (переименование без разрыва выкладки).
                var names = Array.isArray(spec.reqs[rk]) ? spec.reqs[rk] : [spec.reqs[rk]];
                var req = null;
                for (var ni = 0; ni < names.length && !req; ni++) req = findByName(table.reqs, names[ni]);
                if (req) reqs[rk] = String(req.id);
                else if ((spec.optionalReqs || []).indexOf(rk) === -1) missing.push(spec.name + ' → ' + names[0]);
            });
            tables[key] = { id: String(table.id), name: spec.name, reqs: reqs };
        });
        linkDieParams(tables);
        return { ok: missing.length === 0, tables: tables, missing: missing };
    }

    // Параметры ножа, которые живут в его типе (ключи реквизитов «Типа ножа»).
    var DIE_TYPE_PARAMS = ['labelWidth', 'labelLength', 'streams', 'labelsPerRepeat', 'labelGap', 'streamGap', 'edge',
        'cylinder', 'base', 'minFormat', 'optFormat', 'usedFormat', 'sleeveWidth', 'angle', 'actualLength'];

    // Нож читается с параметрами своего типа: t.die.reqs[параметр] = id реквизита «Типа ножа»,
    // а withDieTypes кладёт значения типа в записи ножей под теми же id. Читатели ножа
    // (reqVal(rec, t.die.reqs.streams) и т. п.) так видят параметры типа, как свои колонки.
    // Писать параметры в нож через t.die.reqs нельзя — у ножа этих колонок нет.
    function linkDieParams(tables) {
        var die = tables.die, type = tables.dieType;
        if (!die || !type) return;
        DIE_TYPE_PARAMS.forEach(function(k) { if (type.reqs[k]) die.reqs[k] = type.reqs[k]; });
    }

    // Записи ножей (kvRecords: { id, val, reqs }) + записи «Типа ножа» → копии ножей, в reqs
    // которых добавлены значения реквизитов типа (вместе с ref_<id> у ссылок «Вал», «Основа
    // сырья»). Нож без типа или с типом, которого нет в списке, параметров не получает.
    // t — resolveProductionTables(...).tables.
    function withDieTypes(dieRecs, t, typeRecs) {
        var link = t && t.die && t.die.reqs ? t.die.reqs.type : '';
        var byId = {};
        (typeRecs || []).forEach(function(r) { byId[String(r.id)] = r; });
        return (dieRecs || []).map(function(rec) {
            var typeId = link ? dieTypeId(rec, link) : '';
            var type = typeId ? byId[typeId] : null;
            var reqs = {};
            if (type) Object.keys(type.reqs || {}).forEach(function(k) { reqs[k] = type.reqs[k]; });
            Object.keys((rec && rec.reqs) || {}).forEach(function(k) { reqs[k] = rec.reqs[k]; });
            var out = {};
            Object.keys(rec || {}).forEach(function(k) { out[k] = rec[k]; });
            out.reqs = reqs;
            out.typeId = type ? typeId : '';
            out.typeName = type ? String(type.val == null ? '' : type.val) : '';
            return out;
        });
    }

    // id типа ножа: ссылка «Тип ножа» приходит как ref_<id> = «таблица:id» или сырым id.
    function dieTypeId(rec, link) {
        var reqs = (rec && rec.reqs) || {};
        var raw = reqs['ref_' + link];
        if (raw != null && String(raw).trim() !== '') return String(raw).replace(/^\s*\d+:/, '').split(',')[0].trim();
        var v = reqs[link];
        return v == null || !/^\s*\d+\s*$/.test(String(v)) ? '' : String(v).trim();
    }

    // Вид продукции по значению реквизита: «этикетка» / «рулон»; пусто — «рулон»
    // (позиция заведена до Фазы 2); иное — «» (неизвестный вид, не угадываем).
    // Значение ссылки приходит подписью или парой «id:подпись».
    function productKindOf(raw) {
        var s = norm(String(raw == null ? '' : raw).replace(/^\s*\d+:/, ''));
        if (s === '' || s === PRODUCT_KIND.ROLL || s === 'рулоны') return PRODUCT_KIND.ROLL;
        if (s === PRODUCT_KIND.LABEL) return PRODUCT_KIND.LABEL;
        return '';
    }

    function rowProductKind(row) {
        for (var i = 0; i < PRODUCT_KIND_COLUMNS.length; i++) {
            var v = row ? row[PRODUCT_KIND_COLUMNS[i]] : null;
            if (v != null && String(v).trim() !== '') return productKindOf(v);
        }
        return PRODUCT_KIND.ROLL;
    }

    // Строки отчёта позиций → только позиции производства `kind`.
    // → { rows, unknown } — `unknown` — позиции с видом, которого нет в PRODUCT_KIND:
    // их не получает ни один планировщик, вызывающий называет их вслух.
    function filterPositionRows(rows, kind) {
        var out = { rows: [], unknown: [] };
        (rows || []).forEach(function(row) {
            var k = rowProductKind(row);
            if (k === '') out.unknown.push(row);
            else if (k === kind) out.rows.push(row);
        });
        return out;
    }

    // Виды «Движения пробега» — записи справочника «Вид движения пробега».
    var RUN_KIND = { CUT: 'вырубка', INITIAL: 'начальный остаток' };

    // Вид движения по значению ссылки (подпись или «id:подпись») → RUN_KIND или «».
    function runKindOf(raw) {
        var s = norm(String(raw == null ? '' : raw).replace(/^\s*\d+:/, '')).replace(/\s+/g, ' ');
        for (var k in RUN_KIND) if (RUN_KIND[k] === s) return s;
        return '';
    }

    // Дата движения → unix-секунды. object/ отдаёт DATETIME числом, report/ — строкой
    // «ДД.ММ.ГГГГ ЧЧ:ММ:СС» (время сервера, Europe/Moscow, UTC+3 без перехода).
    function runTime(v) {
        var s = String(v == null ? '' : v).trim();
        if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
        var m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
        if (!m) return NaN;
        return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0) - 3, +(m[5] || 0), +(m[6] || 0)) / 1000;
    }

    // Движения по времени; при равном времени — по id (порядок записи).
    function sortRuns(runs) {
        return (runs || []).slice().sort(function(a, b) {
            var d = (runTime(a.date) || 0) - (runTime(b.date) || 0);
            return d !== 0 ? d : (Number(a.id) || 0) - (Number(b.id) || 0);
        });
    }

    function toRevs(v) {
        return Number(String(v == null ? '' : v).replace(/\s+/g, '').replace(',', '.')) || 0;
    }

    // Пробег ножа по его движениям [{ id, date, kind, revs }]: сумма «вырубки» и
    // «начального остатка» за всю жизнь ножа. → { revs, errors } — движение неизвестного
    // вида в сумму не идёт и называется в errors.
    function dieMileage(runs) {
        var errors = [];
        var revs = 0;
        sortRuns(runs).forEach(function(r) {
            if (runKindOf(r.kind) === '') errors.push('движение ' + (r.id != null ? r.id : '?') + ': неизвестный вид «' + r.kind + '»');
            else revs += toRevs(r.revs);
        });
        return { revs: revs, errors: errors };
    }

    // Пробег всех ножей по строкам отчёта движений (`die_runs`: die_id, run_id, run_date,
    // run_kind, revs). → { die_id: { revs, runs, errors } }; нож без движений в индекс
    // не попадает — его пробег 0.
    function dieMileageIndex(rows) {
        var byDie = {};
        (rows || []).forEach(function(r) {
            var id = String(r.die_id == null ? '' : r.die_id).trim();
            if (id === '') return;
            (byDie[id] = byDie[id] || []).push({ id: r.run_id, date: r.run_date, kind: r.run_kind, revs: r.revs });
        });
        var out = {};
        Object.keys(byDie).forEach(function(id) {
            var m = dieMileage(byDie[id]);
            out[id] = { revs: m.revs, runs: byDie[id].length, errors: m.errors };
        });
        return out;
    }

    // История пробега ножа: движения по времени с «Накоплено» — пробегом после этого
    // движения. → [{ id, date, kind, revs, accumulated }].
    function dieRunHistory(runs) {
        var acc = 0;
        return sortRuns(runs).map(function(r) {
            var k = runKindOf(r.kind);
            if (k !== '') acc += toRevs(r.revs);
            return { id: r.id, date: r.date, kind: k || String(r.kind == null ? '' : r.kind), revs: toRevs(r.revs), accumulated: acc };
        });
    }

    // Число из настройки: «1 200 000», «1200000», «0,5». Пусто и мусор → NaN.
    function parseSettingNumber(v) {
        var s = String(v == null ? '' : v).replace(/[\s ]+/g, '').replace(',', '.');
        return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
    }

    // Ресурс ножа, об: ресурс его марки, а если марки нет или у марки ресурс не задан —
    // ресурс по умолчанию (настройка DIE_RESOURCE_DEFAULT_REV). → { revs, source }:
    // source 'brand' | 'default'; ресурса нет нигде — { revs: NaN, source: '' }.
    function dieResource(brandResource, defaultResource) {
        var b = parseSettingNumber(brandResource);
        if (b > 0) return { revs: b, source: 'brand' };
        var d = parseSettingNumber(defaultResource);
        if (d > 0) return { revs: d, source: 'default' };
        return { revs: NaN, source: '' };
    }

    // Износ ножа против его ресурса: 'ok' — меньше 90 % ресурса, 'near' — от 90 %,
    // 'over' — ресурс выработан, нож пора утилизировать; ресурса нет — '' (не определяется).
    var DIE_WEAR_NEAR_SHARE = 0.9;
    function dieWearLevel(revs, resource) {
        var t = parseSettingNumber(resource);
        if (!(t > 0)) return '';
        var m = Number(revs) || 0;
        if (m >= t) return 'over';
        if (m >= t * DIE_WEAR_NEAR_SHARE) return 'near';
        return 'ok';
    }

    // Состояния ножа — записи справочника «Состояние ножа» (начальные данные —
    // docs/scripts/apply_label_schema_5301.py). Подбирается только «Рабочий».
    var DIE_STATE = {
        WORKING: 'Рабочий',
        RESERVE: 'Резерв',
        EXPERTISE: 'На экспертизе',
        WRITTEN_OFF: 'Списан'
    };

    // Состояние по значению ссылки (подпись или «id:подпись») → DIE_STATE или «»
    // (пусто или «нет данных» из базы ножей).
    function dieStateOf(raw) {
        var s = norm(String(raw == null ? '' : raw).replace(/^\s*\d+:/, '')).replace(/\s+/g, ' ');
        for (var k in DIE_STATE) if (norm(DIE_STATE[k]) === s) return DIE_STATE[k];
        return '';
    }

    // Кнопки карточки ножа: действие → состояние, в которое оно переводит.
    var DIE_ACTION = { RETURN: 'return', RESERVE: 'reserve', EXPERTISE: 'expertise', WRITE_OFF: 'writeOff' };
    var DIE_ACTION_TARGET = {};
    DIE_ACTION_TARGET[DIE_ACTION.RETURN] = DIE_STATE.WORKING;
    DIE_ACTION_TARGET[DIE_ACTION.RESERVE] = DIE_STATE.RESERVE;
    DIE_ACTION_TARGET[DIE_ACTION.EXPERTISE] = DIE_STATE.EXPERTISE;
    DIE_ACTION_TARGET[DIE_ACTION.WRITE_OFF] = DIE_STATE.WRITTEN_OFF;
    var DIE_ACTION_LABEL = {};
    DIE_ACTION_LABEL[DIE_ACTION.RETURN] = 'Вернуть в работу';
    DIE_ACTION_LABEL[DIE_ACTION.RESERVE] = 'В резерв';
    DIE_ACTION_LABEL[DIE_ACTION.EXPERTISE] = 'На экспертизу';
    DIE_ACTION_LABEL[DIE_ACTION.WRITE_OFF] = 'Списать';

    // Переход состояния ножа по кнопке. → { ok: true, state } | { ok: false, error }.
    // Списанный нож утилизирован и из «Списан» не выходит.
    function dieStateAction(state, action) {
        var from = dieStateOf(state);
        var to = DIE_ACTION_TARGET[action];
        if (!to) return { ok: false, error: 'неизвестное действие «' + action + '»' };
        if (from === DIE_STATE.WRITTEN_OFF) return { ok: false, error: 'нож списан — состояние не меняется' };
        if (from === to) return { ok: false, error: 'нож уже в состоянии «' + to + '»' };
        return { ok: true, state: to };
    }

    // Допустимые кнопки для состояния → [{ action, label, state }].
    function dieStateActions(state) {
        var out = [];
        [DIE_ACTION.RETURN, DIE_ACTION.RESERVE, DIE_ACTION.EXPERTISE, DIE_ACTION.WRITE_OFF].forEach(function(a) {
            var r = dieStateAction(state, a);
            if (r.ok) out.push({ action: a, label: DIE_ACTION_LABEL[a], state: r.state });
        });
        return out;
    }

    // Что сделать с «начальным остатком» ножа при импорте пробега из 1С:
    //   { op: 'new', revs }        — записи нет, создать;
    //   { op: 'none' }               — запись есть с тем же пробегом;
    //   { op: 'set', id, revs }    — перезаписать существующую запись;
    //   { op: 'error', ids, error }  — записей несколько, какую править — не угадываем.
    function initialRunPlan(runs, revs) {
        var initial = (runs || []).filter(function(r) { return runKindOf(r.kind) === RUN_KIND.INITIAL; });
        var m = Number(revs) || 0;
        if (initial.length === 0) return { op: 'new', revs: m };
        if (initial.length > 1) {
            var ids = initial.map(function(r) { return String(r.id); });
            return { op: 'error', ids: ids, error: 'у ножа несколько записей «начальный остаток»: ' + ids.join(', ') };
        }
        if ((Number(initial[0].revs) || 0) === m) return { op: 'none' };
        return { op: 'set', id: String(initial[0].id), revs: m };
    }

    // Раппорт вала: шаг зуба 1/8″ = 3.175 мм (вал 96 → 304.8 мм).
    var TOOTH_PITCH_MM = 3.175;
    var REPEAT_TOLERANCE_MM = 0.06;   // раппорт в базе 1С округлён до десятых мм

    function toNumLoose(v) {
        return Number(String(v == null ? '' : v).replace(',', '.'));
    }

    function cylinderRepeatMm(teeth) {
        return Math.round(toNumLoose(teeth) * TOOTH_PITCH_MM * 1000) / 1000;
    }

    // Пробег и ресурс ножа измеряются в оборотах: один оборот = один раппорт вала.
    // Обороты = метры × 1000 / раппорт, мм (целое); раппорт неизвестен — NaN: число не выдумывается.
    function revsFromMeters(meters, repeatMm) {
        var m = toNumLoose(meters), r = toNumLoose(repeatMm);
        return m >= 0 && r > 0 ? Math.round(m * 1000 / r) : NaN;
    }

    // Метры вырубки за обороты на валу с раппортом repeatMm (0 — раппорт неизвестен).
    function metersFromRevs(revs, repeatMm) {
        var n = toNumLoose(revs), r = toNumLoose(repeatMm);
        return n >= 0 && r > 0 ? n * r / 1000 : 0;
    }

    // Пара «зубья ↔ раппорт» вала. → { ok } | { ok: false, error }.
    function checkCylinderRepeat(teeth, repeat) {
        var t = toNumLoose(teeth);
        if (String(teeth == null ? '' : teeth).trim() === '' || !(t > 0) || Math.round(t) !== t) {
            return { ok: false, error: 'вал «' + teeth + '»: число зубьев должно быть целым и больше нуля' };
        }
        var want = cylinderRepeatMm(t);
        if (!(Math.abs(toNumLoose(repeat) - want) <= REPEAT_TOLERANCE_MM)) {
            return { ok: false, error: 'вал ' + t + ': раппорт ' + repeat + ' мм не сходится с ' + t + ' × 3.175 = ' + want + ' мм' };
        }
        return { ok: true };
    }

    // Раппорт ножа из базы 1С против раппорта его вала. Пустой раппорт ножа — не ошибка:
    // раппорт берётся из вала. → { ok } | { ok: false, error }.
    function checkDieRepeat(dieRepeat, cylinderTeeth) {
        if (dieRepeat == null || String(dieRepeat).trim() === '') return { ok: true };
        var want = cylinderRepeatMm(cylinderTeeth);
        if (!(Math.abs(toNumLoose(dieRepeat) - want) <= REPEAT_TOLERANCE_MM)) {
            return { ok: false, error: 'раппорт ножа ' + dieRepeat + ' мм не сходится с раппортом вала ' + cylinderTeeth + ' (' + want + ' мм)' };
        }
        return { ok: true };
    }

    var NUM = '(\\d+(?:[.,]\\d+)?)';
    var KNIFE_TYPE_RE = new RegExp('^([DДдd]|' + NUM.slice(1, -1) + ')\\s*[хХxX×*]\\s*' + NUM +
        '\\s*\\(\\s*' + NUM + '\\s*\\)\\s*(?:(\\d+)\\s*руч\\S*)?$');

    function toNum(s) {
        return Number(String(s).replace(',', '.'));
    }

    // «Тип ножей» из 1С → { ok: true, width, length, sleeveWidth, streams, round }
    // или { ok: false, error } без чисел: кривая строка — ошибка этой строки, а не нули.
    //   «85 х 38 (80)»          → 85 × 38, втулка 80, ручьёв не указано (null);
    //   «18 х 18 (80)15 ручъев» → 18 × 18, втулка 80, 15 ручьёв;
    //   «D х 40 (76)»           → круглая, диаметр 40 (width = length = 40).
    function parseKnifeType(raw) {
        var src = String(raw == null ? '' : raw).trim();
        var m = KNIFE_TYPE_RE.exec(src);
        if (!m) {
            return { ok: false, error: 'тип ножей «' + src + '» не разобран: нужен вид «Ш х Д (ширина втулки)», например «85 х 38 (80)»' };
        }
        var round = /^[DДдd]$/.test(m[1]);
        var length = toNum(m[2]);
        var width = round ? length : toNum(m[1]);
        var sleeveWidth = toNum(m[3]);
        var streams = m[4] != null ? Number(m[4]) : null;
        if (!(width > 0) || !(length > 0) || !(sleeveWidth > 0) || (streams !== null && !(streams > 0))) {
            return { ok: false, error: 'тип ножей «' + src + '»: размер этикетки, ширина втулки и число ручьёв должны быть больше нуля' };
        }
        return { ok: true, width: width, length: length, sleeveWidth: sleeveWidth, streams: streams, round: round };
    }

    // Допуск размера ножа по размеру этикетки (ideav/crm#5720): «До 19 – 0,1; от 20 до 32 – 0,5;
    // от 33 и далее – 0,9; иначе — нет ножа». Размер — ширина, длина или диаметр, мм; допуск
    // ± на каждую сторону. Дробные между 19 и 20 относятся к нижней ступени (< 20 → 0,1).
    // Размер не задан или не больше нуля → NaN (ножа не подобрать).
    function dieSizeTolerance(mm) {
        var v = typeof mm === 'number' ? mm : Number(String(mm == null ? '' : mm).replace(',', '.').trim());
        if (!(v > 0) || !isFinite(v)) return NaN;
        if (v < 20) return 0.1;
        if (v < 33) return 0.5;
        return 0.9;
    }

    // Форма по «Типу ножа»/«Типу ножей»: 'round' («D х 40 (76)», «D-20»), 'rect' («Ш х Д …»),
    // '' — по имени не определить (#5720).
    // Круглый тип по имени: «D х 40 (76)» и живые «D 52 (80)», «D 20 (80) (13 ручьёв)»,
    // «D 20 (70 13/3/3.446)» — буква D (лат./кир.), необязательный «х», число. parseKnifeType
    // формы без «х» не разбирает (ok:false), поэтому форму определяет этот признак.
    function isRoundKnifeType(name) {
        return /^\s*[DДдd]\s*(?:[хХxX×*\-–—]\s*)?\d/.test(String(name == null ? '' : name));
    }

    function knifeShape(name) {
        var src = String(name == null ? '' : name).trim();
        if (!src) return '';
        if (isRoundKnifeType(src)) return 'round';
        if (/^\d+(?:[.,]\d+)?\s*[хХxX×*]\s*\d/.test(src)) return 'rect';
        return '';
    }

    // Форма позиции: из «Типа ножей» (1С); без него — прямоугольная, если ширина ≠ длине
    // (круглая этикетка квадратная по размеру); иначе '' (неизвестно).
    function positionShape(pos) {
        var p = pos || {};
        var s = p.shape === 'round' || p.shape === 'rect' ? p.shape : knifeShape(p.knifeType);
        if (s) return s;
        var w = numOrNaN(p.width), l = numOrNaN(p.length);
        return w > 0 && l > 0 && Math.abs(w - l) > SIZE_TOLERANCE_MM ? 'rect' : '';
    }

    // Нож не годится по форме: круглый («D…») к прямоугольной этикетке и наоборот. Форма ножа
    // или позиции неизвестна — не отсекаем.
    function shapeMismatch(pos, die) {
        var ps = positionShape(pos), ds = knifeShape(die && die.typeName);
        return !!(ps && ds && ps !== ds);
    }

    // Размер ножа в допуске по ступеням от размера этикетки: каждая сторона ±dieSizeTolerance
    // от своего размера (ширина — по ширине, длина — по длине; круглая — диаметр). Точный
    // размер (±0,05) годится всегда. cap — необязательный верхний предел допуска, мм
    // (настройка LABEL_DIE_SIZE_TOLERANCE_MM; не меньше 0,05).
    function dieWithinLadder(pos, die, cap) {
        var w = numOrNaN(pos && pos.width), l = numOrNaN(pos && pos.length);
        var dw = numOrNaN(die && die.width), dl = numOrNaN(die && die.length);
        if (!(w > 0) || !(l > 0) || !(dw > 0) || !(dl > 0)) return false;
        var c = numOrNaN(cap);
        var side = function(label, dieSide) {
            var t = dieSizeTolerance(label);
            if (c >= 0) t = Math.min(t, c);
            return Math.abs(dieSide - label) <= Math.max(t, SIZE_TOLERANCE_MM) + 1e-9;
        };
        return side(w, dw) && side(l, dl);
    }

    // Сырьё из строки заказа 1С («Номенклатура»): слово сразу за «шт.» и клей — как в импорте
    // (parseNomenclature в label-import-core.js; тест сверяет оба). → { material, glue }.
    function orderMaterial(nomenclature) {
        var s = String(nomenclature == null ? '' : nomenclature);
        var mat = /шт\.?\s+(\S+)/i.exec(s);
        var material = mat && !/^(намотка|вт\.?|каучук|акрил)/i.test(mat[1]) ? mat[1] : '';
        var gl = /(каучук|акрил\S*|hot\s*melt)/i.exec(s);
        return { material: material, glue: gl ? gl[1] : '' };
    }

    // ── Сырьё этикетки: марки и кроссы (ideav/crm#5799) ──
    // Марка — запись «Сырья этикетки» с номером в начале названия («0043 SG/HM/YG»). Кросс — запись
    // с несколькими номерами через «/» («0043/0060»): группа взаимозаменяемых марок, как «Вид сырья»
    // MR377/MWR265 у резки. Позиция ссылается на кросс; мастер-рулон и партия джамбо — на марку.

    // Номера марок из названия записи: «0043/0060» → ['0043', '0060'], «0043 SG/HM/YG» → ['0043'],
    // «ПП белый каучук» → [].
    function materialMarks(name) {
        var m = /^\s*(\d{2,4}(?:\s*\/\s*\d{2,4})*)(?=\s|$)/.exec(String(name == null ? '' : name));
        if (!m) return [];
        return m[1].split('/').map(function(s) { s = s.trim(); return ('0000' + s).slice(-4); });
    }

    // Подходит ли сырьё b под сырьё a (и наоборот): та же запись или общая марка
    // (рулон 0060 подходит позиции с кроссом 0043/0060). a, b — { id, name }.
    function sameMaterial(a, b) {
        var ai = String(a && a.id != null ? a.id : '').trim(), bi = String(b && b.id != null ? b.id : '').trim();
        if (ai !== '' && ai === bi) return true;
        var an = norm(a && a.name), bn = norm(b && b.name);
        if (an !== '' && an === bn) return true;
        var am = materialMarks(a && a.name), bm = materialMarks(b && b.name);
        return am.some(function(x) { return bm.indexOf(x) >= 0; });
    }

    // Сырьё позиции по номенклатуре 1С — правило заказчика (файл «Сырье.xlsx», #5799):
    // П/Гл каучук 0043/0060, ЭКО каучук 0044/0061, ТОП каучук 0045/0062, ТОП мороз 0046,
    // Vellum каучук 0056/0072, П/П каучук 0047/0063, П/П матовый каучук 0055/0071, П/П акрил 0052/0064,
    // П/П матовый акрил 0053/0070, П/П прозрачный акрил 0057, П/Гл съёмный клей 0059, термо ПП каучук 0073;
    // подложка PET: П/Гл каучук 0074, П/П акрил 0075, П/П матовый акрил 0076;
    // MCHR ZNAK 11 — 0056, 12 — 0055, 14 — 0053. Клей не указан (ошибка в номенклатуре), «Образец», PET у других — сырья нет.
    // → { code: '0043/0060' } | { code: '', reason }
    function labelMaterialCode(nomenclature) {
        var s = String(nomenclature == null ? '' : nomenclature);
        var tail = /шт\.?\s+(.*)$/i.exec(s);
        var t = (tail ? tail[1] : s).toLowerCase().replace(/ё/g, 'е');
        var none = function(reason) { return { code: '', reason: reason }; };
        if (/^\s*образец/.test(t)) return none('образец — сырья нет');
        var mchr = /mchr\s*znak\s*(\d+)/.exec(t);
        if (mchr) return mchr[1] === '11' ? { code: '0056' } : mchr[1] === '12' ? { code: '0055' } : mchr[1] === '14' ? { code: '0053' } : none('марка MCHR ZNAK ' + mchr[1] + ' без сырья');
        // Обозначение — первое известное слово («7-ми рядная П/гл каучук» → П/Гл).
        var words = t.split(/\s+/), kind = '';
        for (var i = 0; i < words.length && !kind; i++) {
            var w = words[i];
            kind = /^(п\/гл|пгл)$/.test(w) ? 'pgl' : w === 'эко' ? 'eco' : w === 'топ' ? 'top'
                : /^vellum$/.test(w) ? 'vellum' : (w === 'п/п' || w === 'пп') ? 'pp' : w === 'термо' ? 'thermo' : '';
        }
        if (!kind) return none('обозначение «' + (String(tail ? tail[1] : s).trim().split(/\s+/)[0] || '') + '» не опознано');
        var rubber = /каучук|куачук/.test(t), acryl = /акрил/.test(t), matte = /матов/.test(t);
        var pet = /\bpet\b|пэт/.test(t);
        // «прозрачный акрил» — сырьё, «с прозрачным скотчем» — нет.
        var clear = /прозрачн\S*\s+(акрил|каучук|куачук)/.test(t);
        if (kind === 'top' && /мороз/.test(t)) return { code: '0046' };
        if (kind === 'pgl' && /съемн/.test(t)) return { code: '0059' };
        if (pet) {
            if (kind === 'pgl' && rubber) return { code: '0074' };
            if (kind === 'pp' && acryl) return { code: matte ? '0076' : '0075' };
            return none('подложка PET — сырья нет');
        }
        if (kind === 'thermo') return /пп|п\/п/.test(t) && rubber ? { code: '0073' } : none('термо — сырья нет');
        if (kind === 'pp') {
            if (acryl) return { code: clear ? '0057' : matte ? '0053/0070' : '0052/0064' };
            if (rubber && !clear) return { code: matte ? '0055/0071' : '0047/0063' };
            return none('у П/П не указан клей');
        }
        if (!rubber) return none('не указан клей');
        return { code: { pgl: '0043/0060', eco: '0044/0061', top: '0045/0062', vellum: '0056/0072' }[kind] };
    }

    // «Номенклатура 1С: <текст>; …» из «Примечания» позиции → текст номенклатуры или ''.
    function orderNomenclatureFromNote(note) {
        var m = /(?:^|;\s*)Номенклатура 1С:\s*([^;]*)/.exec(String(note == null ? '' : note));
        return m ? m[1].trim() : '';
    }

    // ── Позиция заказа этикетки: подбор ножа, минимальная партия, ИТС (ideav/crm#5324) ──

    // Как у позиции выбран нож — значение реквизита «Подбор ножа».
    // «близкий» — точного по размеру ножа нет, взят ближайший в пределах допуска (#5569).
    var DIE_PICK = { FOUND: 'подобран', NEAR: 'близкий', MANUAL: 'вручную', NONE: 'нет ножа' };

    var SIZE_TOLERANCE_MM = 0.05;   // размеры в 1С — до десятых мм («102 х 120,5»)
    var REPEAT_FIT_SLACK_MM = 0.5;  // как repeatFit в импорте 1С: округление м/э в листе

    function numOrNaN(v) {
        var s = String(v == null ? '' : v).trim();
        return s === '' ? NaN : toNumLoose(s);
    }

    function refLabel(raw) {
        return norm(String(raw == null ? '' : raw).replace(/^\s*\d+:/, ''));
    }

    function fmtMm(v) {
        return String(v).replace('.', ',');
    }

    // Этикетки раппорта ножа помещаются на окружность вала: на раппорте × (длина + м/э) ≤
    // раппорт вала + 0,5 мм. Длина — фактическая (actualLength), без неё — номинальная. Раппорт
    // или «на раппорте» не заданы — проверка не применяется (true).
    function dieRepeatFits(d) {
        var rep = numOrNaN(d.repeatMm), per = numOrNaN(d.labelsPerRepeat);
        var len = numOrNaN(d.actualLength) > 0 ? numOrNaN(d.actualLength) : numOrNaN(d.length);
        if (!(rep > 0) || !(per > 0) || !(len > 0)) return true;
        var gap = numOrNaN(d.labelGap) > 0 ? numOrNaN(d.labelGap) : 0;
        return per * (len + gap) <= rep + REPEAT_FIT_SLACK_MM + 1e-9;
    }

    // Автоподбор ножа под позицию.
    //   pos  — { width, length, base, orderStreams, knifeStreams }: размер этикетки, основа
    //          сырья позиции, ручьёв в рулоне заказа (пусто = 1), ручьёв из «Типа ножей» 1С
    //          (null — не указано);
    //   dies — [{ id, no, width, length, base, streams, selectable, revs, labelsPerRepeat,
    //          labelGap, actualLength, repeatMm }]: selectable — состояние ножа с «Нож
    //          подбирается», revs — пробег, об;
    //   opts — { sizeTolerance }: допуск размера, мм (LABEL_DIE_SIZE_TOLERANCE_MM; 0 — точно).
    // Нож подходит, если размер совпал (без поворота) точно или каждая сторона отличается не
    // больше допуска; основа та же, состояние подбирается, ручьёв ножа кратно ручьям заказа и
    // равно ручьям «Типа ножей», если они указаны; этикетки помещаются на раппорт вала
    // (dieRepeatFits). Точные важнее близких; из близких — меньшее отклонение (сумма по
    // сторонам); дальше наименьший пробег, при равенстве — меньший номер.
    // → { ok: true, die, candidates, near } | { ok: false, die: null, candidates: [], reason }:
    // reason называет первое невыполненное условие.
    function pickDie(pos, dies, opts) {
        var p = pos || {};
        var w = numOrNaN(p.width), l = numOrNaN(p.length);
        var none = function(reason) { return { ok: false, die: null, candidates: [], reason: reason }; };
        if (!(w > 0) || !(l > 0)) return none('размер этикетки не задан');
        var tol = numOrNaN(opts && opts.sizeTolerance);
        if (!(tol > SIZE_TOLERANCE_MM)) tol = SIZE_TOLERANCE_MM;
        var size = fmtMm(w) + '×' + fmtMm(l);
        var base = refLabel(p.base);
        var orderStreams = numOrNaN(p.orderStreams);
        if (!(orderStreams > 0)) orderStreams = 1;
        var knifeStreams = p.knifeStreams == null || String(p.knifeStreams).trim() === '' ? null : numOrNaN(p.knifeStreams);
        var within = function(d, t) { return Math.abs(numOrNaN(d.width) - w) <= t + 1e-9 && Math.abs(numOrNaN(d.length) - l) <= t + 1e-9; };
        var dev = function(d) { return Math.abs(numOrNaN(d.width) - w) + Math.abs(numOrNaN(d.length) - l); };

        // Близкие — и в допуске настройки, и в ступенях допуска по размеру этикетки (#5720).
        var bySize = (dies || []).filter(function(d) { return within(d, tol) && dieWithinLadder(p, d, tol); });
        if (!bySize.length) {
            return none('нет ножа ' + size + ' (допуск ±' + fmtMm(Math.min(tol, Math.max(dieSizeTolerance(w), dieSizeTolerance(l)))) + ' мм)');
        }
        var byShape = bySize.filter(function(d) { return !shapeMismatch(p, d); });
        if (!byShape.length) {
            return none('нож ' + size + ' есть только ' + (positionShape(p) === 'round' ? 'прямоугольный' : 'круглый') + ' — форма этикетки не совпадает');
        }
        bySize = byShape;
        if (base === '') return none('у сырья позиции не задана основа — нож ' + size + ' не подобрать');
        var byBase = bySize.filter(function(d) { return refLabel(d.base) === base; });
        if (!byBase.length) return none('нож ' + size + ' есть только на другой основе (нужна «' + base + '»)');
        var bySel = byBase.filter(function(d) { return d.selectable === true; });
        if (!bySel.length) return none('нож ' + size + ' есть, но ни один не в состоянии, в котором нож подбирается');
        var byStreams = bySel.filter(function(d) {
            var s = numOrNaN(d.streams);
            return s > 0 && s % orderStreams === 0 && (knifeStreams === null || s === knifeStreams);
        });
        if (!byStreams.length) {
            return none('нож ' + size + ' есть, но ручьёв ножа (' + bySel.map(function(d) { return d.streams; }).join(', ') + ') не кратно ' +
                orderStreams + ' ручьям заказа' + (knifeStreams !== null ? ' или не равно ' + knifeStreams + ' из «Типа ножей»' : ''));
        }
        var byRepeat = byStreams.filter(dieRepeatFits);
        if (!byRepeat.length) {
            return none('нож ' + size + ' есть, но этикетки не помещаются на раппорт вала (' +
                byStreams.map(function(d) { return '№ ' + d.no; }).join(', ') + ') — проверьте вал, длину или «на раппорте»');
        }
        var exact = byRepeat.filter(function(d) { return within(d, SIZE_TOLERANCE_MM); });
        var near = !exact.length;
        var sorted = (near ? byRepeat : exact).slice().sort(function(a, b) {
            if (near) {
                var da = dev(a), db = dev(b);
                if (Math.abs(da - db) > 1e-9) return da - db;
            }
            var ma = Number(a.revs) || 0, mb = Number(b.revs) || 0;
            if (ma !== mb) return ma - mb;
            return String(a.no).localeCompare(String(b.no), 'ru', { numeric: true });
        });
        return { ok: true, die: sorted[0], candidates: sorted, near: near };
    }

    // Нож позиции с учётом ручного выбора: pos.pick = DIE_PICK.MANUAL и pos.dieId — нож
    // выбран вручную и держится, даже если автоподбор дал бы другой; выбранного ножа нет в
    // списке — «нет ножа», другим не подменяется. Иначе — pickDie (opts — его допуск).
    // → { ok, pick, die, candidates, reason }.
    function positionDie(pos, dies, opts) {
        var p = pos || {};
        if (p.pick === DIE_PICK.MANUAL && p.dieId != null && String(p.dieId) !== '') {
            var id = String(p.dieId);
            var d = (dies || []).filter(function(x) { return String(x.id) === id; })[0];
            if (!d) return { ok: false, pick: DIE_PICK.NONE, die: null, candidates: [], reason: 'выбранного вручную ножа ' + id + ' нет в базе' };
            return { ok: true, pick: DIE_PICK.MANUAL, die: d, candidates: [d] };
        }
        var r = pickDie(p, dies, opts);
        return { ok: r.ok, pick: r.ok ? (r.near ? DIE_PICK.NEAR : DIE_PICK.FOUND) : DIE_PICK.NONE, die: r.die, candidates: r.candidates, reason: r.reason };
    }

    // Минимальная партия — этикеток с одного мастер-рулона через нож:
    // floor(длина МР, мм / раппорт, мм) × этикеток на раппорте × ручьёв ножа.
    // die — { repeatMm, labelsPerRepeat, streams }; mrLengthM — длина МР, м (настройка).
    // → { ok: true, labels, repeats } | { ok: false, error }.
    function labelMinBatch(die, mrLengthM) {
        if (!die) return { ok: false, error: 'нож не подобран' };
        var rep = numOrNaN(die.repeatMm), per = numOrNaN(die.labelsPerRepeat), st = numOrNaN(die.streams);
        var len = numOrNaN(mrLengthM);
        if (!(rep > 0)) return { ok: false, error: 'у ножа нет раппорта (вал не задан)' };
        if (!(per > 0)) return { ok: false, error: 'у ножа не задано «Ручьев / (этикеток) на раппорте»' };
        if (!(st > 0)) return { ok: false, error: 'у ножа не задано «Ручьёв»' };
        if (!(len > 0)) return { ok: false, error: 'длина мастер-рулона не задана' };
        var repeats = Math.floor(len * 1000 / rep + 1e-9);
        return { ok: true, repeats: repeats, labels: repeats * per * st };
    }

    // Потребность позиции: этикеток = рулонов × этикеток в рулоне; раппортов =
    // ceil(этикеток / (этикеток на раппорте × ручьёв ножа)); метраж вырубки = раппорты ×
    // раппорт; мастер-рулонов расчётное (дробное, masterRollsExact, 2 знака) = метраж / длина МР;
    // мастер-рулонов = ceil этого числа (целых рулонов под резерв); коэффициент использования сырья =
    // ширина этикетки × ручьёв ножа / исп. формат ножа (3 знака).
    // → { ok: true, labels, repeats, meters, masterRolls, masterRollsExact, useRatio } | { ok: false, labels, error }.
    function labelPositionDemand(pos, die, mrLengthM) {
        var p = pos || {};
        var labels = (numOrNaN(p.rolls) || 0) * (numOrNaN(p.labelsPerRoll) || 0);
        if (!die) return { ok: false, labels: labels, error: 'нож не подобран' };
        var rep = numOrNaN(die.repeatMm), per = numOrNaN(die.labelsPerRepeat), st = numOrNaN(die.streams);
        if (!(rep > 0) || !(per > 0) || !(st > 0)) return { ok: false, labels: labels, error: 'у ножа не заданы раппорт, этикеток на раппорте или ручьи' };
        var repeats = Math.ceil(labels / (per * st) - 1e-9);
        var meters = Math.round(repeats * rep) / 1000;
        var len = numOrNaN(mrLengthM);
        var fmt = numOrNaN(die.usedFormat), w = numOrNaN(p.width);
        return {
            ok: true,
            labels: labels,
            repeats: repeats,
            meters: meters,
            masterRolls: len > 0 ? Math.ceil(meters / len - 1e-9) : null,
            masterRollsExact: len > 0 ? Math.round(meters / len * 100) / 100 : null,
            useRatio: fmt > 0 && w > 0 ? Math.round(w * st / fmt * 1000) / 1000 : null
        };
    }

    // Что держит позицию: blocks — в планирование высечки не идёт (нет ножа; ИТС отмечен
    // вручную как нужный и не подтверждён; автопризнака по размеру нет, #5318; менеджер отметил
    // «Нужно заказать нож», #5569), warnings — видно менеджеру, но не держит (меньше минимальной партии).
    // p — { pick, itsNeeded, itsConfirmed, dieToOrder, labels, minBatch }. → { ready, blocks, warnings }.
    function labelPositionFlags(p) {
        var x = p || {};
        var blocks = [], warnings = [];
        if (x.pick !== DIE_PICK.FOUND && x.pick !== DIE_PICK.NEAR && x.pick !== DIE_PICK.MANUAL) blocks.push(DIE_PICK.NONE);
        if (x.dieToOrder === true) blocks.push('нужно заказать нож');
        if (x.itsNeeded === true && x.itsConfirmed !== true) blocks.push('ждёт подтверждения ИТС');
        var labels = numOrNaN(x.labels), min = numOrNaN(x.minBatch);
        if (min > 0 && labels >= 0 && labels < min) warnings.push('меньше минимальной партии (' + min + ' шт)');
        return { ready: blocks.length === 0, blocks: blocks, warnings: warnings };
    }

    return {
        PRODUCT_KIND: PRODUCT_KIND,
        core: {
            PRODUCT_KIND: PRODUCT_KIND,
            PRODUCT_KIND_COLUMNS: PRODUCT_KIND_COLUMNS,
            PRODUCTION_CONFIGS: PRODUCTION_CONFIGS,
            resolveProductionTables: resolveProductionTables,
            DIE_TYPE_PARAMS: DIE_TYPE_PARAMS,
            withDieTypes: withDieTypes,
            RUN_KIND: RUN_KIND,
            runKindOf: runKindOf,
            dieMileage: dieMileage,
            dieMileageIndex: dieMileageIndex,
            dieRunHistory: dieRunHistory,
            runTime: runTime,
            parseSettingNumber: parseSettingNumber,
            dieResource: dieResource,
            dieWearLevel: dieWearLevel,
            DIE_STATE: DIE_STATE,
            DIE_ACTION: DIE_ACTION,
            dieStateOf: dieStateOf,
            dieStateAction: dieStateAction,
            dieStateActions: dieStateActions,
            initialRunPlan: initialRunPlan,
            cylinderRepeatMm: cylinderRepeatMm,
            revsFromMeters: revsFromMeters,
            metersFromRevs: metersFromRevs,
            checkCylinderRepeat: checkCylinderRepeat,
            checkDieRepeat: checkDieRepeat,
            productKindOf: productKindOf,
            rowProductKind: rowProductKind,
            filterPositionRows: filterPositionRows,
            parseKnifeType: parseKnifeType,
            dieSizeTolerance: dieSizeTolerance,
            isRoundKnifeType: isRoundKnifeType,
            knifeShape: knifeShape,
            positionShape: positionShape,
            shapeMismatch: shapeMismatch,
            dieWithinLadder: dieWithinLadder,
            orderMaterial: orderMaterial,
            materialMarks: materialMarks,
            sameMaterial: sameMaterial,
            labelMaterialCode: labelMaterialCode,
            orderNomenclatureFromNote: orderNomenclatureFromNote,
            DIE_PICK: DIE_PICK,
            pickDie: pickDie,
            positionDie: positionDie,
            labelMinBatch: labelMinBatch,
            labelPositionDemand: labelPositionDemand,
            labelPositionFlags: labelPositionFlags
        }
    };
});

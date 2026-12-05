// Словарь схемы atex: имена таблиц, отчёты, колонки отчётов, лимиты строк и адрес
// отчёта (ideav/crm#5800, пакет 2).
//
// Рабочие места находят таблицы и колонки ПО ИМЕНАМ (числовые id у каждой сборки базы
// свои). Имя, которое знают несколько рабочих мест, живёт здесь одной строкой: переименовали
// таблицу или колонку отчёта — правка в одном месте.
//
// Подключение — как atex-common.js: в шаблоне тег ДО скрипта рабочего места (с `defer`),
// модуль кладёт себя в `window.AtexSchema`; в Node — `require('./atex-schema.js')`.
// Зависимостей нет.
//
// Правило: правишь этот файл — поднимай версию во ВСЕХ шаблонах, где он подключён.

(function(root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.AtexSchema = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function() {
    'use strict';

    // ─────────────────────────── Таблицы ───────────────────────────
    // Ключ → имена таблицы: первое — текущее имя, следующие — прежние имена той же таблицы
    // (базы, собранные до переименования). Поиск — `AtexCommon.tableByName(meta, names)`.
    var TABLES = {
        cut: ['Задание в производство', 'Производственная резка'],
        supply: ['Обеспечение'],
        slitter: ['Слиттер'],
        materialBatch: ['Партия сырья'],
        material: ['Вид сырья'],
        strip: ['Полоса'],
        finishedBatch: ['Партия ГП'],
        jumbo: ['Номер джамбо'],
        shiftEvent: ['Событие смены'],
        sleeveTask: ['Задание на втулки', 'Задача на втулки'],
        sleeveCutter: ['Втулкорез'],
        sleeve: ['Диаметр втулки'],
        sleeveMaterial: ['Материал втулки'],
        order: ['Заказ'],
        position: ['Заказанное количество', 'Позиция заказа'],
        client: ['Клиент'],
        leader: ['Лидер'],
        actualWidth: ['Фактическая ширина резки'],
        maxStock: ['Максимальный запас'],
        settings: ['Настройка'],
        downtime: ['Отпуск'],
        calendar: ['Календарь'],
        freeze: ['Заморозка'],
        journal: ['Журнал'],
        materialUse: ['Расход сырья'],
        opTimes: ['Время операции, мин'],
        packPlace: ['Упаковочное место'],
        warehouse: ['Склад'],
        unit: ['Ед.изм.'],
        materialMove: ['Движение сырья']
    };

    // Текущее имя таблицы (строка).
    function tableName(key) {
        var names = TABLES[key];
        if (!names) throw new Error('atex-schema: нет таблицы «' + key + '»');
        return names[0];
    }

    // Все имена таблицы, текущее первым (копия — правка снаружи словарь не портит).
    function tableNames(key) {
        tableName(key);
        return TABLES[key].slice();
    }

    // ─────────────────────────── Отчёты и лимиты строк ───────────────────────────
    // Ключ → имя отчёта (`report/<имя>`). Отчёты заводятся на сервере; рабочее место знает
    // только имя и колонки.
    var REPORTS = {
        cutPlanning: 'cut_planning',
        cutStrips: 'cut_strips',
        slitterCuts: 'slitter_cuts',
        slittersList: 'slitters_list',
        nextCutSetup: 'next_cut_setup',
        taskJumbo: 'task_jumbo',
        shiftEvents: 'slitter_shift_events',
        materialBatches: 'material_batches',
        positionsList: 'positions_list',
        preferableWidths: 'preferable_widths',
        packers: 'packers',            // задания упаковщика, фильтр по упаковочному месту
        packState: 'packer',           // состояние упаковки «Партий ГП» для планирования
        gpPack: 'gp_pack',             // «Партии ГП» заданий: факт/упаковано/заказ — закрытие заказов (#5912)
        packSizes: 'pack_sizes',
        sleeveTasks: 'sleeve_tasks',
        sleeveBatchesActive: 'sleeve_batches_active',
        nextOrder: 'nextOrder',
        ordersList: 'orders_list',
        approveOrder: 'approve_order',
        approvePosition: 'approve_position',
        orderPipeline: 'order_pipeline',
        materialStock: 'material_stock',
        ordersStatusCount: 'orders_status_count'
    };

    // Ключ отчёта → сколько строк запрашиваем. Ответ РОВНО такой длины — признак усечения:
    // лимит самого отчёта режет выборку молча, поэтому рабочие места говорят об этом вслух.
    // Отчёта нет в списке — запрос без LIMIT.
    var LIMITS = {
        cutPlanning: 5000,
        cutStrips: 20000,
        slitterCuts: 2000,
        slittersList: 1000,
        nextCutSetup: 2000,
        taskJumbo: 100,
        shiftEvents: 5000,
        shiftEventsPage: 1000,         // шаг постраничного чтения журнала смены на пульте слиттера
        materialBatches: 5000,
        // positions_list отдаёт позиции незакрытых заказов, от новых заказов к старым (#5917):
        // лимит отрезает самые старые, ответ ровно в лимит планировщик показывает ошибкой.
        positionsList: 3000,
        packers: 5000,
        packState: 5000,
        gpPack: 10000,
        packSizes: 1000,
        sleeveTasks: 5000,
        sleeveBatchesActive: 5000,
        ordersList: 5000
    };

    // ─────────────────────────── Колонки отчёта cut_planning ───────────────────────────
    // Значение берётся из первой непустой колонки списка (`rowValue`). Колонки нет в отчёте —
    // значение неизвестно, и читающий код обходится без него, а не подставляет ноль.
    var CUT_PLANNING_COLUMNS = {
        plannedRuns: ['cut_planned_runs', 'cut_plan_runs', 'cut_planned_qty', 'cut_plan_qty',
            'cut_planned_count', 'cut_plan_count', 'cut_qty_plan'],
        actualRuns: ['cut_runs_fact'],                 // «Кол-во резок факт» задания
        duration: ['cut_duration', 'cut_duration_min', 'cut_duration_minutes'],
        timing: ['cut_timing'],
        knifeSetup: ['cut_knife_setup_min', 'cut_knife_setup', 'cut_setup_knife_min'],
        materialWinding: ['cut_material_winding_min', 'cut_material_setup_min', 'cut_setup_material_min'],
        cutTime: ['cut_time', 'cut_cut_leader_min', 'cut_run_leader_min'],   // «Резка и Лидер»
        firstPart: ['cut_first_part', 'cut_first_part_id', 'cut_head_id', 'cut_chain_head'],
        runLength: ['cut_length', 'cut_footage', 'cut_footage_m'],
        supplyFootage: ['supply_footage', 'supply_length', 'supply_length_m'],
        supplyRolls: ['supply_rolls', 'supply_qty', 'supply_quantity', 'supply_roll_count'],
        dueDate: ['due_date', 'position_due_date', 'supply_due_date', 'supply_position_due_date']
    };

    // Имена реквизитов «Задания в производство» (поиск колонки по заголовку): текущее первым.
    var CUT_REQ_NAMES = {
        plannedRuns: ['Кол-во резок план', 'Кол-во план'],
        runLength: ['Метраж, м', 'Погонаж план, м', 'Длина, м'],
        started: ['Начато', 'Дата начала', 'Старт', 'Время начала']
    };

    // Имена реквизитов «Задания в производство», которые пишет пульт и читают другие места.
    CUT_REQ_NAMES.finished = ['Закончено', 'Дата завершения', 'Завершено', 'finished_at'];

    // Имена реквизитов «Партии сырья»: флаг «в работе» (BOOLEAN, «-1» — снята).
    var BATCH_REQ_NAMES = {
        active: ['В работе', 'Активно', 'Активная', 'Действует']
    };

    // Статусы «Задания в производство» (сравнение без регистра, «ё» = «е»).
    //   done    — резка сделана: склад оприходует, этап «Резка» на дашборде пройден;
    //   skipped — резка вышла из очереди без выпуска (пульт может «Возобновить», #3646).
    // В очереди пульта «завершена» = done + skipped.
    var CUT_STATUS = {
        done: ['Завершён', 'Завершен', 'Завершена', 'Готова', 'Готово', 'Готов'],
        skipped: ['Пропущена']
    };

    // Первое непустое значение строки отчёта среди колонок `names`; ничего нет → ''.
    function rowValue(row, names) {
        for (var i = 0; i < names.length; i++) {
            if (row && row[names[i]] != null && row[names[i]] !== '') return row[names[i]];
        }
        return '';
    }

    // ─────────────────────────── Адрес отчёта ───────────────────────────
    // reportUrl('cut_planning', { FR_cut_slitter_id: 12 }, 5000)
    //   → 'report/cut_planning?JSON_KV&LIMIT=0,5000&FR_cut_slitter_id=12'
    // Путь относительный: рабочее место приставляет к нему '/<база>/'.
    // `filters` — объект «параметр → значение» в порядке ключей; значение null, undefined
    // или '' параметр не ставит; остальные кодируются encodeURIComponent ('%' → '%25').
    // `limit` — число N (строки 0..N) или пара [смещение, сколько]; не задан — без LIMIT.
    function reportUrl(name, filters, limit) {
        var url = 'report/' + name + '?JSON_KV';
        if (Array.isArray(limit)) url += '&LIMIT=' + limit[0] + ',' + limit[1];
        else if (limit != null) url += '&LIMIT=0,' + limit;
        if (filters) Object.keys(filters).forEach(function(k) {
            var v = filters[k];
            if (v == null || v === '') return;
            url += '&' + k + '=' + encodeURIComponent(String(v));
        });
        return url;
    }

    // Адрес отчёта по ключу словаря: имя из REPORTS, лимит из LIMITS.
    function report(key, filters) {
        if (!REPORTS[key]) throw new Error('atex-schema: нет отчёта «' + key + '»');
        return reportUrl(REPORTS[key], filters, LIMITS[key]);
    }

    return {
        TABLES: TABLES,
        tableName: tableName,
        tableNames: tableNames,
        REPORTS: REPORTS,
        LIMITS: LIMITS,
        CUT_PLANNING_COLUMNS: CUT_PLANNING_COLUMNS,
        CUT_REQ_NAMES: CUT_REQ_NAMES,
        BATCH_REQ_NAMES: BATCH_REQ_NAMES,
        CUT_STATUS: CUT_STATUS,
        rowValue: rowValue,
        reportUrl: reportUrl,
        report: report
    };
});

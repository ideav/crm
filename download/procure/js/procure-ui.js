/* PROCURE: общие элементы экранов (плитки, правка записи, окно позиций, перерисовка).
   Расчёты - в procure-core.js, транспорт - в procure-app.js. */
(function () {
    'use strict';
    var W = window.Procure;
    /* Плитка-показатель на дашбордах план/дефицит. */
    W.tile = function (t, v, kind) {
        return W.el('div', { 'class': 'pc-tile pc-tile-' + kind }, [
            W.el('div', { 'class': 'pc-tile-v', text: v }),
            W.el('div', { 'class': 'pc-tile-t', text: t })
        ]);
    };
    /* Правка записи: POST _m_set, применение полей к локальной копии, перерисовка и тост.
       opts: { after: перерисовка, toast: текст при успехе }. */
    W.setStatus = function (record, fields, opts) {
        opts = opts || {};
        return W.post('_m_set/' + record._id + '?JSON', fields).then(function () {
            Object.keys(fields).forEach(function (k) { record[k] = fields[k]; });
            if (opts.after) opts.after();
            if (opts.toast) W.toast(opts.toast);
            return record;
        }).catch(function (e) { W.toast(e.message, true); return null; });
    };
    /* Окно с таблицей дочерних строк (позиции заявки/заказа). note - узел над таблицей. */
    W.childrenModal = function (title, rows, cols, note) {
        var t = W.table(cols, rows, { empty: 'Позиции не добавлены' });
        W.modal(title, note ? W.el('div', {}, [note, t]) : t, [{ text: 'Закрыть' }]);
    };
    /* Контейнер с перерисовкой: draw(fill) чистит контейнер и строит содержимое заново. */
    W.redraw = function () {
        var api = { host: W.el('div') };
        api.draw = function (fill) { api.host.innerHTML = ''; fill(api.host); return api.host; };
        return api;
    };
})();

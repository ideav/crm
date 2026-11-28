/* QMS: карточка несоответствия (расследование 5 почему / 8D, действия, проверка эффективности, закрытие), назначение владельца, регистрация. */
(function () {
    'use strict';
    var Q = window.Qms, C = Q.core;
    function nextNo(list, prefix) {
        /* роли с ограниченным видом реестра не видят все номера: берут номер из серии 9000+, чтобы не столкнуться с уникальным ключом */
        if (!(Q.isAdmin() || Q.roleIs(/директор|инженер/i))) { var have = {}; list.forEach(function (x) { have[x.no] = 1; }); var no; do { no = prefix + String(9000 + Math.floor(Math.random() * 999)); } while (have[no]); return no; }
        var m = 0; list.forEach(function (x) { var k = parseInt(String(x.no).replace(/\D+/g, '').slice(-4), 10) || 0; if (k > m) m = k; }); return prefix + String(m + 1).padStart(4, '0'); }
    Q.nextNo = nextNo;
    function fail(e) { Q.toast(e.message || String(e), true); }
    function field(label, html) { return Q.el('div', { html: '<small>' + Q.esc(label) + '</small>' + html }); }
    function isMaster() { return Q.isAdmin() || Q.roleIs(/директор|инженер/i); }
    function canCheck() { return Q.isAdmin() || Q.roleIs(/директор|инженер/i); }

    /* Назначить владельца и срок: срок по умолчанию берётся из класса. */
    Q.assign = function (M, r, after) {
        var isN = r.kind === 'Несоответствие', who = Q.pickList(M.staff.map(function (s) { return s.name; }), C.owned(r.owner) ? r.owner : '');
        var due = Q.input('date', r.due !== null && r.due !== undefined ? C.isoOf(r.due) : '');
        var upd = function () { if (isN && r.cls && r.found !== null) { var d = Math.max(C.dueFor(r.found, r.cls, M.classes), M.today + 1); if (!due.value || r.due < M.today) due.value = C.isoOf(d); } };
        upd();
        var err = Q.el('div', {});
        Q.modal('Назначить владельца: ' + r.no, Q.el('div', {}, [Q.el('p', { 'class': 'q-sub', text: r.text }), Q.field('Владелец', who), Q.field('Срок', due, isN ? 'по классу «' + r.cls + '» - ' + C.plural(M.classes.filter(function (c) { return c.name === r.cls; })[0].days, 'день', 'дня', 'дней') + ' от выявления; просроченный срок переносится на завтра' : ''), err]), [
            { text: 'Отмена' },
            { text: 'Назначить', cls: 'q-primary', fn: function (close) {
                if (!who.value) { err.innerHTML = '<div class="q-warnbox q-e">Выберите владельца.</div>'; return false; }
                if (!due.value) { err.innerHTML = '<div class="q-warnbox q-e">Укажите срок.</div>'; return false; }
                var s = M.staff.filter(function (x) { return x.name === who.value; })[0], f = { 'Ответственный': who.value, 'Логин владельца': s.login, 'Срок устранения': due.value }, ops = [];
                if (!isN) { f = { 'Ответственный': who.value, 'Логин владельца': s.login, 'Срок ответа': due.value }; if (r.status === 'Получена') f['Статус рекламации'] = 'Расследование'; }
                else if (r.status === 'Зарегистрировано') f['Статус несоответствия'] = 'Расследование';
                ops.push({ op: 'set', id: r.id, fields: f });
                if (Q.canWrite('Журнал качества')) ops.push(Q.logOp(M, r.no, 'Назначен владелец ' + who.value + ', срок ' + C.fmtD(C.parseD(due.value))));
                Q.batch(ops).then(function () { close(); Q.toast(r.no + ': владелец ' + who.value); after(); }).catch(fail);
                return false;
            } }]);
    };

    /* Регистрация несоответствия: класс задаёт срок, владелец можно назначить сразу. */
    Q.newNcr = function (M, preset, after) {
        preset = preset || {};
        var text = Q.input('textarea', preset.text || ''), cls = Q.pickList(M.classes.map(function (c) { return c.name; }), preset.cls || 'Значительное', false),
            src = Q.pickList(['Входной контроль', 'Производство', 'Склад', 'Рекламация', 'Аудит'], preset.src || 'Производство', false), cause = Q.pickList(M.causes.map(function (c) { return c.name; }), preset.cause || ''),
            raw = Q.pickList(M.raws.slice().reverse().slice(0, 60).map(function (x) { return [x.no, x.no + ' ' + x.mat]; }), preset.rawNo || ''), prod = Q.pickList(M.prods.slice().reverse().slice(0, 60).map(function (x) { return [x.no, x.no + ' ' + x.name]; }), preset.prodNo || ''),
            line = Q.pickList(M.lines, preset.line || ''), who = Q.pickList(M.staff.map(function (s) { return s.name; }), ''), err = Q.el('div', {});
        var m = Q.modal('Зарегистрировать несоответствие', Q.el('div', {}, [Q.field('Что произошло', text), Q.el('div', { 'class': 'q-fields' }, [Q.field('Класс', cls), Q.field('Где выявлено', src), Q.field('Причина (можно позже)', cause), Q.field('Партия сырья', raw), Q.field('Партия продукции', prod), Q.field('Участок', line), Q.field('Владелец (можно позже)', who)]), err]), [
            { text: 'Отмена' },
            { text: 'Зарегистрировать', cls: 'q-primary', fn: function (close) {
                var f = { text: text.value, cls: cls.value, src: src.value, rawNo: raw.value, prodNo: prod.value, line: line.value }, e = C.validateNcr(f);
                if (e.length) { err.innerHTML = e.map(function (x) { return '<div class="q-warnbox q-e">' + Q.esc(x) + '</div>'; }).join(''); return false; }
                var no = nextNo(M.ncrs, 'НС-26-'), rw = M.I.rawBy[raw.value], s = M.staff.filter(function (x) { return x.name === who.value; })[0], found = M.today;
                var fields = { 'Несоответствие': no, 'Описание несоответствия': text.value, 'Класс несоответствия': cls.value, 'Статус несоответствия': who.value ? 'Расследование' : 'Зарегистрировано', 'Дата выявления': C.isoOf(found), 'Срок устранения': C.isoOf(C.dueFor(found, cls.value, M.classes)), 'Источник': src.value,
                    'Решение по партии': 'Ждёт решения', 'Логин владельца': s ? s.login : 'нет', 'Логин регистратора': Q.ctx.user || 'нет' };
                if (who.value) fields['Ответственный'] = who.value; if (cause.value) fields['Причина'] = cause.value; if (raw.value) { fields['Партия сырья'] = raw.value; if (rw) fields['Поставщик'] = rw.sup; } if (prod.value) fields['Партия продукции'] = prod.value; if (line.value) fields['Участок'] = line.value;
                var ops = [{ op: 'new', id: 'Несоответствие', up: 1, fields: fields }];
                if (Q.canWrite('Журнал качества')) ops.push(Q.logOp(M, no, 'Зарегистрировано несоответствие: ' + text.value));
                Q.batch(ops).then(function () { close(); Q.toast('Зарегистрировано ' + no + ', срок ' + C.fmtD(C.dueFor(found, cls.value, M.classes))); if (after) after(no); }).catch(fail);
                return false;
            } }]);
        return m;
    };

    Q.ncrCard = function (M, r, after) {
        var n = r.ref, capas = M.capas.filter(function (a) { return a.ncrNo === n.no; }), m, ta = {}, steps = M.steps.filter(function (s) { return s.form === M.rules.form; }).sort(function (a, b) { return a.n - b.n; });
        function refresh() { m.close(); after(n.no); }
        var cs = C.causes(M.ncrs, M.capas, M.today, 180, M.rules.threshold).filter(function (c) { return c.cause === n.cause; })[0];
        var body = Q.el('div', {}, [
            Q.el('div', { html: Q.lightHtml(r) + ' ' + Q.clsBadge(n.cls) + ' ' + Q.statusBadge(n.status) }),
            Q.el('p', { text: n.text }),
            Q.el('div', { 'class': 'q-fields' }, [
                field('Владелец', Q.ownerHtml(n.owner)), field('Срок', Q.dueHtml(r, M)), field('Выявлено', Q.esc(C.fmtD(n.found)) + ', ' + Q.esc(n.src)), field('Причина', Q.esc(n.cause || 'не определена') + (cs && cs.repeat ? ' <span class="q-badge q-bad">повтор: ' + cs.inWin + ' за 180 дн</span>' : '')),
                field('Партия сырья', n.rawNo ? '<a href="' + Q.url('trace') + '#raw=' + encodeURIComponent(n.rawNo) + '">' + Q.esc(n.rawNo) + '</a>' : '-'), field('Партия продукции', n.prodNo ? '<a href="' + Q.url('trace') + '#prod=' + encodeURIComponent(n.prodNo) + '">' + Q.esc(n.prodNo) + '</a>' : '-'),
                field('Поставщик', Q.esc(n.sup || '-')), field('Участок', Q.esc(n.line || '-')), field('Решение по партии', Q.esc(n.decision || '-'))]),
            Q.el('div', { 'class': 'q-acts' }, [
                Q.canWrite('Несоответствие') && !n.closed ? Q.btn(C.owned(n.owner) ? 'Сменить владельца или срок' : 'Назначить владельца', function () { m.close(); Q.assign(M, r, function () { after(n.no); }); }, C.owned(n.owner) ? '' : 'q-primary') : null,
                n.prodNo || n.rawNo ? Q.btn('Цепочка партий', function () { location.href = Q.url('trace') + '#' + (n.prodNo ? 'prod=' + encodeURIComponent(n.prodNo) : 'raw=' + encodeURIComponent(n.rawNo)) + (n.rawNo ? '&sus=' + encodeURIComponent(n.rawNo) : ''); }) : null])
        ]);
        /* решение по партии */
        if (Q.canWrite('Несоответствие') && !n.closed) {
            var dec = Q.pickList(['Ждёт решения', 'Годна', 'Доработка', 'Брак', 'Возврат поставщику'], n.decision || 'Ждёт решения', false);
            dec.onchange = function () { Q.update(n.id, { 'Решение по партии': dec.value }).then(function () { Q.toast('Решение по партии: ' + dec.value); n.decision = dec.value; }).catch(fail); };
            body.appendChild(Q.el('h3', { text: 'Решение по партии' })); body.appendChild(dec);
        }
        /* расследование */
        body.appendChild(Q.el('h3', { text: 'Расследование: ' + M.rules.form }));
        var box = Q.el('div', { 'class': 'q-steps' }, [Q.el('small', { 'class': 'q-muted', text: 'Загрузка...' })]); body.appendChild(box);
        var rowsByName = {};
        Q.answers(n.id).then(function (a) {
            a.forEach(function (x) { rowsByName[x['Ответ по ступени']] = x; }); box.innerHTML = '';
            steps.forEach(function (s) { var t = Q.input('textarea', rowsByName[s.name] ? rowsByName[s.name]['Ответ'] : '', { rows: 2, placeholder: s.hint }); if (!Q.canWrite('Ответ по ступени') || n.closed) t.disabled = true; ta[s.name] = t; box.appendChild(Q.el('div', { 'class': 'q-step' }, [Q.el('b', { text: s.name }), t])); });
            if (Q.canWrite('Ответ по ступени') && !n.closed) box.appendChild(Q.btn('Сохранить расследование', function () {
                var ops = []; steps.forEach(function (s) { var v = ta[s.name].value, ex = rowsByName[s.name]; if (ex && ex['Ответ'] !== v) ops.push({ op: 'set', id: ex._id, fields: { 'Ответ': v } }); else if (!ex && v.trim()) ops.push({ op: 'new', id: 'Ответ по ступени', up: n.id, fields: { 'Ответ по ступени': s.name, 'Ответ': v } }); });
                if (!ops.length) return Q.toast('Изменений нет');
                if (Q.canWrite('Журнал качества')) ops.push(Q.logOp(M, n.no, 'Обновлено расследование (' + M.rules.form + ')'));
                var next = C.statusFor(n, capas); if (n.status === 'Зарегистрировано' && C.owned(n.owner)) ops.push({ op: 'set', id: n.id, fields: { 'Статус несоответствия': 'Расследование' } });
                Q.batch(ops).then(function () { Q.toast('Расследование сохранено'); }).catch(fail);
            }, 'q-primary'));
        });
        /* действия и проверка эффективности */
        body.appendChild(Q.el('h3', { text: 'Корректирующие и предупреждающие действия' }));
        capas.forEach(function (a) {
            var late = a.done === null && a.due < M.today, st = a.done !== null ? 'выполнено ' + C.fmtDM(a.done) : 'до ' + C.fmtDM(a.due) + (late ? ' - просрочено на ' + C.plural(M.today - a.due, 'день', 'дня', 'дней') : '');
            var acts = [];
            if (a.done === null && Q.canWrite('Корректирующее действие') && (isMaster() || a.execLogin === Q.ctx.user)) acts.push(Q.btn('Выполнено', function () { markDone(a); }, 'q-small'));
            if (a.done !== null && a.check !== 'Эффективно' && a.check !== 'Неэффективно' && canCheck() && Q.canWrite('Корректирующее действие')) { acts.push(Q.btn('Эффективно', function () { check(a, 'Эффективно'); }, 'q-small')); acts.push(Q.btn('Неэффективно', function () { check(a, 'Неэффективно'); }, 'q-small q-danger')); }
            body.appendChild(Q.el('div', { 'class': 'q-capa' }, [Q.el('div', { html: '<b>' + Q.esc(a.no) + '</b> ' + Q.badge(a.kind, 'info') + ' ' + Q.esc(a.text) + '<br><small class="' + (late ? 'q-red' : 'q-muted') + '">' + Q.esc(a.exec) + ', ' + Q.esc(st) + '</small>' +
                (a.done !== null ? '<br><small class="q-muted">Проверка эффективности: ' + Q.esc(a.check) + (a.checkDue !== null ? ', ' + (a.check === 'Ждёт проверки' ? 'до ' : '') + C.fmtD(a.checkDue) : '') + '</small>' : '') }), Q.el('div', { 'class': 'q-acts' }, acts)]));
        });
        if (!capas.length) body.appendChild(Q.el('p', { 'class': 'q-note', text: 'Действий нет: несоответствие нельзя закрыть без корректирующего действия и проверки эффективности.' }));
        function markDone(a) { var d = M.today, ops = [{ op: 'set', id: a.id, fields: { 'Дата выполнения': C.isoOf(d), 'Проверка эффективности': 'Ждёт проверки', 'Срок проверки': C.isoOf(C.checkDue(d, M.rules.checkDays)) } }];
            var left = capas.filter(function (x) { return x !== a && x.done === null; }).length; if (!left && n.status !== 'Закрыто' && Q.canWrite('Несоответствие')) ops.push({ op: 'set', id: n.id, fields: { 'Статус несоответствия': 'Проверка эффективности' } });
            if (Q.canWrite('Журнал качества')) ops.push(Q.logOp(M, n.no, 'Выполнено действие ' + a.no + '; проверка эффективности до ' + C.fmtD(C.checkDue(d, M.rules.checkDays))));
            Q.batch(ops).then(function () { Q.toast(a.no + ' выполнено'); refresh(); }).catch(fail); }
        function check(a, v) { var ops = [{ op: 'set', id: a.id, fields: { 'Проверка эффективности': v, 'Дата проверки': C.isoOf(M.today) } }]; if (Q.canWrite('Журнал качества')) ops.push(Q.logOp(M, n.no, 'Проверка эффективности ' + a.no + ': ' + v.toLowerCase()));
            Q.batch(ops).then(function () { Q.toast(a.no + ': ' + v.toLowerCase()); refresh(); }).catch(fail); }
        /* добавить действие и закрыть */
        var foot = [];
        if (!n.closed && Q.canWrite('Корректирующее действие') && isMaster()) foot.push({ text: 'Добавить действие', fn: function () { addCapa(); return true; } });
        if (!n.closed && Q.canWrite('Несоответствие') && isMaster()) foot.push({ text: 'Закрыть несоответствие', cls: 'q-primary', fn: function () {
            var e = C.closeErrors(n, capas); if (e.length) { Q.toast('Закрыть нельзя: ' + e.join(' '), true); return false; }
            var ops = [{ op: 'set', id: n.id, fields: { 'Статус несоответствия': 'Закрыто', 'Дата закрытия': C.isoOf(M.today) } }]; if (Q.canWrite('Журнал качества')) ops.push(Q.logOp(M, n.no, 'Закрыто. Решение по партии: ' + n.decision));
            Q.batch(ops).then(function () { Q.toast(n.no + ' закрыто'); after(n.no); }).catch(fail); return true; } });
        foot.push({ text: 'Закрыть окно' });
        m = Q.modal(n.no, body, foot, true);
        function addCapa() {
            var kind = Q.pickList(['Корректирующее', 'Предупреждающее'], 'Корректирующее', false), text = Q.input('textarea', ''), who = Q.pickList(M.staff.map(function (s) { return s.name; }), C.owned(n.owner) ? n.owner : ''), due = Q.input('date', C.isoOf(M.today + 14)), err = Q.el('div', {});
            Q.modal('Новое действие по ' + n.no, Q.el('div', {}, [Q.field('Вид', kind), Q.field('Что сделать', text), Q.field('Исполнитель', who), Q.field('Срок', due), err]), [{ text: 'Отмена', fn: function () { Q.ncrCard(M, r, after); } }, { text: 'Добавить', cls: 'q-primary', fn: function (close) {
                if (text.value.trim().length < 5 || !who.value || !due.value) { err.innerHTML = '<div class="q-warnbox q-e">Заполните, что сделать, исполнителя и срок.</div>'; return false; }
                var s = M.staff.filter(function (x) { return x.name === who.value; })[0], no = nextNo(M.capas, 'КД-26-');
                var ops = [{ op: 'new', id: 'Корректирующее действие', up: 1, fields: { 'Корректирующее действие': no, 'Несоответствие': n.no, 'Вид действия': kind.value, 'Описание действия': text.value, 'Исполнитель': who.value, 'Срок действия': due.value, 'Проверка эффективности': 'Не проверялась', 'Логин исполнителя': s ? s.login : 'нет' } }];
                if (n.status === 'Зарегистрировано' || n.status === 'Расследование') ops.push({ op: 'set', id: n.id, fields: { 'Статус несоответствия': 'Действия назначены' } });
                if (Q.canWrite('Журнал качества')) ops.push(Q.logOp(M, n.no, 'Назначено действие ' + no + ': ' + text.value));
                Q.batch(ops).then(function () { close(); Q.toast(no + ' назначено'); after(n.no); }).catch(fail); return false; } }]);
        }
        return m;
    };
})();

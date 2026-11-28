/* Готовность к отправке (первый клик): замечания до отправки с причиной и источником, прогон проверки, цепочка подписи пакета. */
(function () {
    'use strict';
    var P = window.Xb, C = P.core, N = C.fmtN, tab = 'open';
    function formsOfRule(M, rule) {
        var out = [], codes = [].concat(C.codesOf(rule.left), C.codesOf(rule.right));
        codes.forEach(function (c) { var i = M.indBy[c]; if (i && out.indexOf(i.form) < 0) out.push(i.form); });
        return out;
    }
    function lastVer(M, period) { var l = M.vers.filter(function (v) { return v.period === period.name; }); return l.length ? l[l.length - 1] : null; }
    function again() { P.resetModel(); render(); }
    function runNow(M, period, A, btn) {
        btn.disabled = true;
        P.saveRun(M, period, A).then(function () { P.toast('Проверка выполнена и записана'); again(); }).catch(function (e) { btn.disabled = false; P.toast(e.message, true); });
    }
    function setState(M, period, ver, state, extra, text) {
        var f = { 'Состояние пакета': state }; Object.keys(extra || {}).forEach(function (k) { f[k] = extra[k]; });
        var ops = [{ op: 'set', id: ver.id, fields: f }]; P.withLog(ops, period, text);
        return P.batch(ops).then(function () { P.toast(text); again(); }).catch(function (e) { P.toast(e.message, true); });
    }
    function packageBlock(M, period, ver, R, stale) {
        var box = P.el('div', { 'class': 'xb-card' }, [P.el('h3', { text: 'Пакет за ' + period.name + (ver ? ', версия ' + ver.n : '') })]);
        if (!ver) { box.appendChild(P.el('p', { 'class': 'xb-muted', text: 'Версий пакета пока нет.' })); return box; }
        box.appendChild(P.chain(ver.state));
        box.appendChild(P.el('p', { 'class': 'xb-muted', html: P.esc(('Подготовил: ' + (ver.by || '-') + (ver.signed ? '; подписал: ' + ver.signed : '') + (ver.note ? '. ' + ver.note : '')).replace(/..$/, '.')) }));
        var acts = [], block = !R.ready || stale, why = stale ? ['данные изменились после прогона: перепроверьте'] : R.blockers;
        var can = P.canWrite('Версия пакета');
        if (can && ver.state === 'Черновик' && (P.isManager() || P.isDir())) acts.push(P.btn('Отправить на согласование', function () { setState(M, period, ver, 'На согласовании', {}, 'Пакет ' + period.name + ' v' + ver.n + ' отправлен на согласование'); }, 'xb-primary'));
        if (can && ver.state === 'На согласовании' && (P.isDir() || P.isChief())) { acts.push(P.btn('Согласовать', function () { setState(M, period, ver, 'Согласован', {}, 'Пакет ' + period.name + ' v' + ver.n + ' согласован'); }, 'xb-primary')); acts.push(P.btn('Вернуть в черновик', function () { setState(M, period, ver, 'Черновик', {}, 'Пакет возвращён в черновик'); })); }
        if (can && ver.state === 'Согласован' && P.isChief()) acts.push(P.btn('Подписать', function () { setState(M, period, ver, 'Подписан', { 'Подписал пакет': P.myName(M), 'Ошибок на момент версии': R.errors }, 'Пакет ' + period.name + ' v' + ver.n + ' подписан: ' + P.myName(M)); }, 'xb-primary'));
        if (can && ver.state === 'Подписан' && P.isChief()) acts.push(P.btn('Отметить: отправлен вручную', function () { setState(M, period, ver, 'Отправлен', {}, 'Пакет ' + period.name + ' v' + ver.n + ' отправлен в ЦБ вручную'); }));
        // подпись и согласование блокируются открытыми ошибками
        var guarded = ver.state === 'Черновик' || ver.state === 'На согласовании' || ver.state === 'Согласован';
        acts.forEach(function (b) { if (guarded && block && /Отправить|Согласовать|Подписать/.test(b.textContent)) { b.disabled = true; b.title = 'Сначала снимите замечания: ' + why.join(', '); } });
        box.appendChild(P.el('div', { 'class': 'xb-acts' }, acts));
        if (guarded && block) box.appendChild(P.el('ul', { 'class': 'xb-blockers' }, why.map(function (w) { return P.el('li', { text: w }); })));
        box.appendChild(P.optNote('Сборка пакета XBRL-CSV по таксономии Банка России и отправка в ЦБ - опция: подключим в день обращения. Сейчас пакет готовится из этих форм вручную, а проверки и подпись уже работают здесь.'));
        return box;
    }
    function render() {
        P.mount(function (host, M) {
            var period = P.period(M), A = P.analyze(M, period), run = P.latestRun(M, period), viol = P.violOf(M, run);
            var R = C.readiness(viol, A.recon, M.par), stale = P.stale(M, period, A), days = P.daysLeft(M, period), ver = lastVer(M, period);
            var canRun = P.canWrite('Прогон проверки') && P.canWrite('Нарушение контроля');
            P.head('Готовность к отправке', 'Проверки форм до отправки: что не сходится, почему и кто исправляет. Числа и правила - демо, не официальная таксономия Банка России.').forEach(function (e) { host.appendChild(e); });
            host.appendChild(P.periodBar(M, period));
            var ok = R.ready && !stale, runBtn = canRun ? P.btn('Проверить сейчас', function () { runNow(M, period, A, runBtn); }, ok ? '' : 'xb-primary') : null;
            var dueTxt = period.state === 'Сдан' ? 'Период сдан.' : 'Срок отправки ' + C.fmtD(period.due) + ' (' + C.wd(period.due) + ')' + (days === null ? '' : days >= 0 ? ', осталось ' + C.plural(days, 'день', 'дня', 'дней') : ', просрочено на ' + C.plural(-days, 'день', 'дня', 'дней')) + '.';
            host.appendChild(P.el('div', { 'class': 'xb-hero ' + (ok ? 'xb-hero-good' : 'xb-hero-bad') }, [
                P.el('div', {}, [P.el('h2', { text: ok ? 'Можно подписывать: открытых ошибок нет' : 'Не готов к подписи: ' + (R.blockers.length ? R.blockers.join(', ') : 'нужна перепроверка') }),
                    P.el('p', { text: dueTxt + (run ? ' Последний прогон ' + P.whenText(run.when) + ', ' + run.who.replace(/.$/, '') + '.' : ' Проверок ещё не было.') })]),
                P.el('div', { 'class': 'xb-acts' }, [runBtn])]));
            if (stale && run) host.appendChild(P.el('div', { 'class': 'xb-note', text: 'Значения или правила изменились после последнего прогона. Нажмите «Проверить сейчас»: список ниже обновится, разобранные замечания сохранят статус.' }));
            var active = A.run.results.length;
            host.appendChild(P.el('div', { 'class': 'xb-kpis' }, [
                P.kpi('Открытых ошибок', R.errors, 'контроли, которые блокируют подпись', R.errors ? 'bad' : 'good'), P.kpi('Предупреждений', R.warns, 'нужны обоснование или правка', R.warns ? 'warn' : 'good'),
                P.kpi('Расхождений с учётом', R.gaps, 'форма не совпадает с ОСВ', R.gaps ? 'warn' : 'good'), P.kpi('Правил выполнено', A.run.summary.ok + ' из ' + active, 'из библиотеки контрольных соотношений', A.run.summary.errors ? '' : 'good')]));
            host.appendChild(P.el('h2', { text: 'Формы периода' }));
            host.appendChild(P.el('div', { 'class': 'xb-cols' }, M.forms.map(function (f) {
                var vs = viol.filter(function (v) { var r = M.ruleBy[v.ruleCode]; return r && formsOfRule(M, r).indexOf(f.name) >= 0 && v.state !== 'Исправлено' && v.state !== 'Принято с обоснованием'; });
                var e = vs.filter(function (v) { return v.sev !== 'Предупреждение'; }).length, w = vs.length - e, n = M.inds.filter(function (i) { return i.form === f.name; }).length;
                var link = P.el('a', { href: P.url('form') + '#p=' + encodeURIComponent(period.name) + '&f=' + encodeURIComponent(f.name), text: 'Открыть форму' });
                return P.el('div', { 'class': 'xb-form ' + (e ? 'xb-form-bad' : w ? 'xb-form-warn' : 'xb-form-good') }, [P.el('h4', { text: f.name }),
                    P.el('div', { html: (e ? P.badge(C.plural(e, 'ошибка', 'ошибки', 'ошибок'), 'bad') + ' ' : '') + (w ? P.badge(C.plural(w, 'предупреждение', 'предупреждения', 'предупреждений'), 'warn') + ' ' : '') + (!e && !w ? P.badge('замечаний нет', 'good') : '') }),
                    P.el('small', { 'class': 'xb-muted', text: n + ' показателей, ответственный: ' + f.resp + ', ' + f.tax }), P.el('div', {}, [link])]);
            })));
            host.appendChild(P.el('h2', { text: 'Замечания' }));
            var open = viol.filter(function (v) { return v.state === 'Новое' || v.state === 'В работе'; }), closed = viol.filter(function (v) { return !(v.state === 'Новое' || v.state === 'В работе'); });
            host.appendChild(P.tabs([['open', 'Открытые', open.length], ['done', 'Разобранные', closed.length], ['all', 'Все', viol.length]], tab, function (t) { tab = t; render(); }));
            var list = tab === 'open' ? open : tab === 'done' ? closed : viol;
            list = list.slice().sort(function (a, b) { return (a.sev === 'Предупреждение') - (b.sev === 'Предупреждение') || String(a.ruleCode).localeCompare(b.ruleCode); });
            if (!list.length) host.appendChild(P.el('p', { 'class': 'xb-empty', text: tab === 'open' ? 'Открытых замечаний нет.' : 'Здесь пусто.' }));
            list.forEach(function (v) { host.appendChild(P.violCard(M, period, A, v, again)); });
            host.appendChild(P.packageBlock = packageBlock(M, period, ver, R, stale));
            var csv = P.btn('Выгрузить замечания (CSV)', function () {
                P.download('zamechaniya-' + period.name + '.csv', C.toCsv(viol, [{ t: 'Правило', f: function (v) { return v.ruleCode; } }, { t: 'Серьёзность', f: function (v) { return v.sev; } }, { t: 'Числа', f: function (v) { return v.text; } }, { t: 'Причина', f: function (v) { return v.why; } }, { t: 'Исполнитель', f: function (v) { return v.who; } }, { t: 'Состояние', f: function (v) { return v.state; } }, { t: 'Комментарий', f: function (v) { return v.comment; } }]));
            });
            host.appendChild(P.el('div', { 'class': 'xb-acts' }, [csv]));
        });
    }
    window.addEventListener('hashchange', render);
    render();
})();

/* Бюро пропусков: экран «Согласования». Заявка ждёт одного решения: согласовать или отказать с причиной. */
(function () {
    'use strict';
    var P = window.Vis, C = P.core;
    var st = { tab: 'mine' };
    function cur(q) { return q.approvals.filter(function (a) { return a.decision === 'Ожидает'; })[0]; }
    function act(host, M, q, decision) {
        function go(comment) {
            P.decide(M, q, decision, comment).then(function (res) {
                var t = decision === 'Отказано' ? q.no + ': отказано' : res.delivered ? q.no + ' согласована и сразу передана на КПП' : res.final ? q.no + ' согласована. Автопередача выключена - на КПП заявку передаст бюро' : q.no + ' согласована, дальше: ' + res.request.fields['Ждёт согласующего'];
                P.reload(function (M2) { render(host, P.decorate(M2)); P.toast(t); });
            }).catch(function (x) { P.toast(x.message, true); });
        }
        if (decision === 'Отказано') P.ask('Отказ по заявке ' + q.no, 'Причина отказа (увидит принимающий)', true, go); else go('');
    }
    function line(q) { return '<b>' + P.esc(q.org) + '</b> - ' + P.esc(P.who(q)) + (q.plate ? ', ' + P.esc(q.plate) : '') + '<br><span class="vs-muted">' + P.esc(q.purpose) + '</span>'; }
    function render(host, M) {
        host.innerHTML = '';
        var head = P.isHead(), pend = M.reqs.filter(function (q) { return q.state === 'Ожидает согласования' && cur(q); });
        var mine = pend.filter(function (q) { return cur(q).login === P.ctx.user; });
        var list = st.tab === 'mine' ? mine : pend;
        host.appendChild(P.el('h1', { text: 'Согласования' }));
        host.appendChild(P.el('p', { 'class': 'vs-sub', text: 'Один экран и одна кнопка. Решение сразу видят принимающий и бюро; при отказе нужна причина. Ступени и порядок задаются в настройках режима.' }));
        host.appendChild(P.tabs([['mine', 'Ждут моего решения', mine.length]].concat(head ? [['all', 'Все ожидающие', pend.length]] : []).concat([['done', 'Мои решения']]), st.tab, function (t) { st.tab = t; render(host, M); }));
        if (st.tab === 'done') {
            var d = []; M.reqs.forEach(function (q) { q.approvals.forEach(function (a) { if (a.decision !== 'Ожидает' && (a.login === P.ctx.user || head)) d.push({ q: q, a: a }); }); });
            d.sort(function (x, y) { return y.a.at - x.a.at; });
            host.appendChild(P.table([{ t: 'Решено', html: function (r) { return C.fmtDT(r.a.at); } }, { t: 'Заявка', html: function (r) { return '<b>' + P.esc(r.q.no) + '</b>'; } }, { t: 'Кто', html: function (r) { return line(r.q); } },
                { t: 'Решение', html: function (r) { return P.badge(r.a.decision, r.a.decision === 'Согласовано' ? 'good' : 'bad'); } }, { t: 'Ступень', html: function (r) { return P.esc(r.a.step.replace(/^\d+\. /, '')); } }], d.slice(0, 60), { onrow: function (r) { P.reqCard(M, r.q, []); }, empty: 'Решений пока нет' }));
            return;
        }
        host.appendChild(P.table([
            { t: 'Заявка', html: function (q) { return '<b>' + P.esc(q.no) + '</b><br><span class="vs-muted">подана ' + C.fmtDT(q.submitted) + '</span>'; } }, { t: 'Кто и зачем', html: line },
            { t: 'Визит', html: function (q) { return C.fmtDM(q.visitDay) + ' ' + C.wd(q.visitDay) + ', ' + P.esc(q.time) + '<br><span class="vs-muted">принимает ' + P.esc(q.host) + '</span>'; } },
            { t: 'Ждёт', html: function (q) { var w = q.stepSince === null ? 0 : M.now - q.stepSince; return (w >= M.params.escalate * 60 ? '<span class="vs-red"><b>' + C.span(w) + '</b></span>' : C.span(w)) + '<br><span class="vs-muted">' + P.esc(q.waiting) + '</span>'; } },
            { t: 'Проверка', html: function (q) { return q.hits.length ? '<span class="vs-badge vs-bad">чёрный список</span>' : '<span class="vs-muted">чисто</span>'; } },
            { t: '', node: function (q) { return P.el('div', { 'class': 'vs-acts' }, [P.btn('Согласовать', function () { act(host, M, q, 'Согласовано'); }, 'vs-small vs-primary'), P.btn('Отказать', function () { act(host, M, q, 'Отказано'); }, 'vs-small vs-danger')]); } }],
        list, { onrow: function (q) { P.reqCard(M, q, []); }, rowCls: function (q) { return q.hits.length ? 'vs-r-red' : ''; }, empty: 'Нет заявок, ждущих вашего решения' }));
    }
    P.mount(function (host, M) { render(host, P.decorate(M)); });
})();

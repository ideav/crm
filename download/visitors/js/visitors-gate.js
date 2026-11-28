/* Бюро пропусков: экран «Пост КПП». Один список «ожидаются сегодня», крупные кнопки «Вход» и «Выход», чёрный список виден сразу. */
(function () {
    'use strict';
    var P = window.Vis, C = P.core;
    var st = { tab: 'exp', post: '', q: '' };
    function guard(M) { return M.me ? M.me.name : 'Охранник ' + (P.ctx.user || ''); }
    function go(host, M, g, dir, text) {
        P.mark(g, dir, g.post, guard(M)).then(function () { P.reload(function (M2) { render(host, P.decorate(M2)); P.toast(text); }); }).catch(function (x) { P.toast(x.message, true); });
    }
    function match(g) {
        var q = st.q.trim().toLowerCase(); if (!q) return true;
        return (g.name + ' ' + g.org + ' ' + (g.plate || '') + ' ' + (g.req ? g.req.plate : '') + ' ' + g.reqNo).toLowerCase().indexOf(q) >= 0 || C.normPlate(q) === C.normPlate(g.plate || '');
    }
    function postOk(g) { return !st.post || (g.post || '').indexOf(st.post) === 0; }
    function guestRow(host, M, g, hit) {
        var cls = 'vs-gr' + (hit ? ' vs-gr-bad' : ''), btn;
        if (hit) btn = P.btn('Не пускать', function () { go(host, M, g, 'Отказ', g.name + ': отказ во въезде записан в журнал, режимный отдел уведомлён'); }, 'vs-danger');
        else if (g.in === null) btn = P.btn('Вход', function () { go(host, M, g, 'Вход', g.name + ': вход отмечен ' + C.fmtT(P.now())); }, 'vs-primary vs-big');
        else btn = P.btn('Выход', function () { go(host, M, g, 'Выход', g.name + ': выход отмечен ' + C.fmtT(P.now())); }, 'vs-big');
        return P.el('div', { 'class': cls }, [P.el('div', {}, [P.el('b', { text: g.name }), P.el('div', { 'class': 'vs-muted', text: g.org + (g.plate ? ' - ' + g.plate : '') })]),
            P.el('div', { 'class': 'vs-muted', text: g.in !== null ? 'вошёл ' + C.fmtDT(g.in) : '' }), btn]);
    }
    function expected(host, M) {
        var reqs = M.reqs.filter(function (q) { return q.onPost && q.state !== 'Отклонена' && (q.visitDay === M.today || (q.type === 'Постоянный' && q.visitDay <= M.today && (q.endDay === null || q.endDay >= M.today))); });
        var cards = reqs.map(function (q) {
            var gs = q.guests.filter(function (g) { return g.in === null && match(g) && postOk(g); });
            return { q: q, gs: gs };
        }).filter(function (x) { return x.gs.length; }).sort(function (a, b) { return C.parseHM(a.q.time) - C.parseHM(b.q.time); });
        if (!cards.length) host.appendChild(P.el('p', { 'class': 'vs-empty', text: st.q ? 'По запросу никого нет' : 'Сейчас никого не ожидаем' }));
        var wrap = P.el('div', { 'class': 'vs-cards' });
        cards.forEach(function (x) {
            var q = x.q, hits = q.hits || [], hitNames = {}; hits.forEach(function (h) { if (h.guest) hitNames[h.guest.id] = 1; });
            var carHit = hits.some(function (h) { return !h.guest; });
            var late = C.parseHM(q.time) + q.visitDay * 1440 < M.now - 15;
            var head = P.el('div', { 'class': 'vs-ch' }, [P.el('div', { html: '<span class="vs-time">' + P.esc(q.time) + '</span> <b>' + P.esc(q.org) + '</b>' }), P.el('div', { html: P.stageBadge(q) })]);
            var kids = [head, P.el('div', { 'class': 'vs-muted', html: P.esc(P.who(q)) + ' - к ' + P.esc(q.host) + (q.plate ? ' - <b class="vs-plate">' + P.esc(q.plate) + '</b>' : '') + (q.cargo ? ' - ' + P.esc(q.cargo) : '') + (late ? ' - <span class="vs-red">ждут с ' + P.esc(q.time) + '</span>' : '') })];
            if (carHit || hits.length) kids.push(P.el('div', { 'class': 'vs-warnbox vs-e', html: '<b>Чёрный список:</b> ' + hits.map(function (h) { return P.esc(h.what) + ' - ' + P.esc(h.reason); }).join('; ') + '. Не пропускать, вызвать режимный отдел.' }));
            x.gs.forEach(function (g) { kids.push(guestRow(host, M, g, carHit || !!hitNames[g.id])); });
            if (x.gs.length > 1 && !carHit && !hits.length) kids.push(P.btn('Впустить всех (' + x.gs.length + ')', function () {
                Promise.all(x.gs.map(function (g) { return P.mark(g, 'Вход', g.post, guard(M)); })).then(function () { P.reload(function (M2) { render(host, P.decorate(M2)); P.toast('Вход отмечен: ' + x.gs.length + ' чел.'); }); }).catch(function (e) { P.toast(e.message, true); });
            }, 'vs-primary'));
            wrap.appendChild(P.el('div', { 'class': 'vs-card vs-gcard' + (hits.length ? ' vs-gcard-bad' : late ? ' vs-gcard-late' : '') }, kids));
        });
        host.appendChild(wrap);
    }
    function inside(host, M) {
        var list = C.onSite(M.guests.filter(function (g) { return g.req && g.req.onPost && match(g) && postOk(g); }), M.params, M.now);
        if (!list.length) host.appendChild(P.el('p', { 'class': 'vs-empty', text: 'На территории никого нет' }));
        var wrap = P.el('div', { 'class': 'vs-card' });
        list.forEach(function (g) { var r = guestRow(host, M, g, false); if (g.overstay) { r.classList.add('vs-gr-late'); r.appendChild(P.el('div', { 'class': 'vs-red', text: 'на территории ' + C.span(g.mins) + ' - выход не отмечен?' })); } else r.insertBefore(P.el('div', { 'class': 'vs-muted', text: C.span(g.mins) }), r.children[2]); wrap.appendChild(r); });
        host.appendChild(wrap);
    }
    function shift(host, M) {
        var mine = M.passes.filter(function (p) { return Math.floor(p.at / 1440) === M.today; }).slice(0, 40);
        host.appendChild(P.table([{ t: 'Время', html: function (p) { return C.fmtT(p.at); } }, { t: 'Посетитель', k: 'guest' }, { t: 'Отметка', html: function (p) { return P.badge(p.dir, p.dir === 'Вход' ? 'good' : p.dir === 'Выход' ? 'info' : 'bad'); } }, { t: 'Заявка', k: 'no' }, { t: 'Пост', k: 'post' }], mine, { empty: 'Отметок за сегодня нет' }));
    }
    function render(host, M) {
        host.innerHTML = '';
        var n1 = M.reqs.filter(function (q) { return q.onPost && q.guests.some(function (g) { return g.in === null; }) && (q.visitDay === M.today || q.type === 'Постоянный'); }).length, n2 = C.onSite(M.guests.filter(function (g) { return g.req && g.req.onPost; }), M.params, M.now).length;
        host.appendChild(P.el('h1', { text: 'Пост КПП' }));
        host.appendChild(P.el('p', { 'class': 'vs-sub', text: C.wd(M.today) + ' ' + C.fmtD(M.today) + ', ' + C.fmtT(M.now) + '. Здесь только заявки, которые согласованы и переданы на пост. Паспортные данные охране не показываются.' }));
        var q = P.input('search', st.q, { placeholder: 'Фамилия, организация или номер автомобиля' }); q.oninput = function () { st.q = q.value; var pos = q.selectionStart; render(host, M); var nq = host.querySelector('input[type=search]'); if (nq) { nq.focus(); nq.setSelectionRange(pos, pos); } };
        var ps = P.select([['', 'Все посты']].concat(M.posts.map(function (p) { return [p.name.replace(/ .*/, ''), p.name]; })), st.post); ps.onchange = function () { st.post = ps.value; render(host, M); };
        host.appendChild(P.el('div', { 'class': 'vs-bar' }, [P.field('Поиск', q), P.field('Пост', ps)]));
        host.appendChild(P.tabs([['exp', 'Ожидаются', n1], ['in', 'На территории', n2], ['shift', 'Отметки за сегодня']], st.tab, function (t) { st.tab = t; render(host, M); }));
        (st.tab === 'exp' ? expected : st.tab === 'in' ? inside : shift)(host, M);
    }
    P.mount(function (host, M) { render(host, P.decorate(M)); });
})();

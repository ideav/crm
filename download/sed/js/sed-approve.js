/* SED: Пульт согласований — ступени текущего пользователя (маска [USER]) и просрочки красным. */
(function () {
    'use strict';
    var C = self.SedCore, W = self.Sed;

    W.mount(function () {
        return Promise.all([W.rows('Согласование'), W.soft('object/' + W.tid('Настройки СЭД') + '/?JSON_OBJ&NAMED')]).then(function (r) {
            var steps = r[0], settings = (r[1][0]) || {};
            var today = C.todayIso();
            var root = document.getElementById('sed-app');
            root.innerHTML = '';

            var head = W.el('div', 'sed-head');
            head.appendChild(W.el('h2', null, 'Согласования'));
            var od = C.overdueSteps(steps.map(function (s) {
                return { status: W.val(s['Статус согласования']), deadline: C.fromDmy(s['Срок ступени'] || '') };
            }), today);
            head.appendChild(W.badge(od.length ? od.length + ' ' + C.plural(od.length, 'просрочка', 'просрочки', 'просрочек') + ' красным' : 'просрочек нет', od.length ? 'red' : 'green'));
            root.appendChild(head);

            var box = W.el('div');
            root.appendChild(box);

            function decide(step, yes) {
                var fields = {
                    'Статус согласования': yes ? 'Согласовано' : 'Отклонено',
                    'Дата решения': C.toDmy(today)
                };
                W.ask('Решение по ступени', 'Резолюция (необязательно):', function (text) {
                    if (text) fields['Резолюция'] = text;
                    W.set(step.id, fields).then(function (res) {
                        if (res.status === 200 && !(res.body && res.body.error)) {
                            W.toast('Решение записано: ' + (yes ? 'согласовано' : 'отклонено'), 'ok');
                            setTimeout(function () { location.reload(); }, 700);
                        } else {
                            W.toast('Не записано: ' + ((res.body && (res.body.error || res.body[0] && res.body[0].error)) || 'нет прав'), 'bad');
                        }
                    });
                });
            }

            var mine = steps.slice().sort(function (x, y) {
                /* просрочки наверх по тяжести, дальше по сроку */
                var rx = lateRank(x), ry = lateRank(y);
                if (rx !== ry) return ry - rx;
                return (C.fromDmy(x['Срок ступени'] || '') || '').localeCompare(C.fromDmy(y['Срок ступени'] || '') || '');
            });
            function lateRank(s) {
                var st = W.val(s['Статус согласования']), dl = C.fromDmy(s['Срок ступени'] || '');
                return (st === 'Ожидает' && dl && C.diffDays(dl, today) > 0) ? C.diffDays(dl, today) : 0;
            }
            if (!mine.length) box.appendChild(W.el('div', 'sed-empty', 'Ступеней согласования нет — маска роли показывает только ваши.'));

            mine.forEach(function (s) {
                var status = W.val(s['Статус согласования']);
                var dl = C.fromDmy(s['Срок ступени'] || '');
                var late = status === 'Ожидает' && dl && C.diffDays(dl, today) > 0;
                var card = W.el('div', 'sed-card' + (late ? ' sed-card-late' : ''));
                var can = W.canWrite('Согласование') && status === 'Ожидает';
                var title = W.el('div', 'sed-card-title');
                /* пересчёт просрочки честно через core */
                var lateTxt = late ? W.badgeHtml('просрочено на ' + C.diffDays(dl, today) + ' ' + C.plural(C.diffDays(dl, today), 'день', 'дня', 'дней') + ' (срок ' + C.toDmy(dl) + ')', 'red') : (dl ? ' срок ' + C.toDmy(dl) : ' срок не задан');
                title.innerHTML =
                    W.esc(W.val(s['Документ'])) + ' ' + W.badgeHtml(W.esc(status), W.statusKind(status)) + ' ' + lateTxt;
                card.appendChild(title);
                if (s['Резолюция']) card.appendChild(W.el('div', 'sed-card-text', 'Резолюция: ' + W.esc(s['Резолюция']) + (s['Дата решения'] ? ' · ' + W.esc(s['Дата решения']) : '')));
                var foot = W.el('div', 'sed-card-actions');
                if (s['Ушло в мессенджер'] === 1) foot.appendChild(W.el('span', 'sed-muted', 'задача отправлена в Telegram · '));
                if (can) {
                    foot.appendChild(W.btn('Согласовать', 'btn-ok', function () { decide(s, true); }));
                    foot.appendChild(W.btn('Отклонить', 'btn-bad', function () { decide(s, false); }));
                } else {
                    foot.appendChild(W.el('span', 'sed-muted', 'решение записано'));
                }
                foot.appendChild(W.btn('Открыть документ', 'btn-ghost', function () { W.openDoc(W.refId(s['Документ'])); }));
                card.appendChild(foot);
                box.appendChild(card);
            });

            var note = W.el('div', 'sed-note', C.messengerEnabled(settings)
                ? 'Уведомления в мессенджер включены: при постановке ступени согласующему уходит задача с кнопками «согласовать/отклонить».'
                : 'Уведомления в мессенджер выключены в настройках СЭД.');
            root.appendChild(note);
        });
    });
})();

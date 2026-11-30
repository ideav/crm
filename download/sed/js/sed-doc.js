/* SED: Карточка документа — реквизиты, версии, ступени согласования, журнал доступа. */
(function () {
    'use strict';
    var C = self.SedCore, W = self.Sed;

    W.mount(function () {
        var id = new URLSearchParams(location.search).get('id');
        if (!id) { W.fail(new Error('Не передан id документа (?id=…)')); return; }
        return Promise.all([
            W.rows('Документ', { F_I: id }),
            W.rows('Версия документа', { F_U: id }),
            W.rows('Согласование', { ['F_' + W.tid('Документ')]: '@' + id }),
            W.rows('Журнал доступа', { ['F_' + W.tid('Документ')]: '@' + id, LIMIT: 50 }),
            W.rows('Сотрудник'),
            W.soft('object/' + W.tid('Настройки СЭД') + '/?JSON_OBJ&NAMED')
        ]).then(function (r) {
            var doc = (r[0][0]);
            if (!doc) { W.fail(new Error('Документ не найден или закрыт маской роли')); return; }
            var vers = r[1], steps = r[2], journal = r[3], emps = r[4], settings = r[5][0] || {};
            var today = C.todayIso();
            var root = document.getElementById('sed-app');
            root.innerHTML = '';

            /* журнал: кто открыл карточку (пишем под правами роли, у аудитора WRITE нет) */
            if (W.canWrite('Журнал доступа')) {
                W.newRec('Журнал доступа', {
                    'Журнал доступа': 'Просмотр', 'Документ': id,
                    'Кто': (emps.filter(function (e) { return e['Логин сотрудника'] === W.ctx.user; })[0] || {})['Сотрудник'] || W.ctx.user,
                    'Логин': W.ctx.user, 'Когда': new Date().toISOString().slice(0, 19).replace('T', ' ')
                }).catch(function () {});
            }

            var head = W.el('div', 'sed-head');
            head.appendChild(W.el('h2', null, W.esc(W.val(doc['Документ']))));
            head.appendChild(W.badge(W.esc(doc['Номер документа'] || ''), 'blue'));
            head.appendChild(W.badge(W.esc(W.val(doc['Статус документа'])), W.statusKind(W.val(doc['Статус документа']))));
            root.appendChild(head);

            var grid = W.el('div', 'sed-props');
            [['Вид', 'Вид'], ['Контрагент', 'Контрагент'], ['Папка', 'Папка'], ['Дело', 'Дело'],
             ['Дата документа', 'Дата документа'], ['Дата регистрации', 'Дата регистрации'], ['Срок согласования', 'Срок согласования'],
             ['Ответственный', 'Ответственный']].forEach(function (p) {
                var row = W.el('div', 'sed-prop');
                row.appendChild(W.el('span', 'sed-prop-k', p[0]));
                var v = doc[p[1]];
                row.appendChild(W.el('span', 'sed-prop-v', p[1].indexOf('Дата') === 0 ? W.esc(v || '—') : W.esc(W.val(v || '—'))));
                grid.appendChild(row);
            });
            root.appendChild(grid);

            if (doc['Краткое содержание']) {
                var box0 = W.el('div', 'sed-card');
                box0.appendChild(W.el('h3', null, 'Краткое содержание'));
                box0.appendChild(W.el('div', 'sed-card-text', W.esc(doc['Краткое содержание'])));
                root.appendChild(box0);
            }

            /* версии */
            var vCard = W.el('div', 'sed-card');
            vCard.appendChild(W.el('h3', null, 'Версии файлов'));
            if (!vers.length) vCard.appendChild(W.el('div', 'sed-muted', 'Версий нет'));
            vers.forEach(function (v) {
                var row = W.el('div', 'sed-ver');
                row.innerHTML = '<span class="sed-file"></span> <b>' + W.esc(W.val(v['Версия документа'])) + '</b> — ' +
                    W.esc(v['Комментарий версии'] || '') + ' · ' + W.esc(v['Дата версии'] || '') + ' · ' + W.esc(W.val(v['Автор версии']));
                vCard.appendChild(row);
            });
            if (W.canWrite('Версия документа')) {
                var addV = W.btn('Добавить версию', 'btn-ghost', function () {
                    W.ask('Новая версия', 'Имя файла и комментарий (вторая строка):', function (text) {
                        var lines = text.split('\n');
                        W.newRec('Версия документа', {
                            'Версия документа': lines[0] || 'новый_файл.pdf', 'Комментарий версии': lines[1] || '',
                            'Дата версии': C.toDmy(today), 'Автор версии': W.ctx.user
                        }).then(function (res) {
                            if (res.status === 200) { W.toast('Версия добавлена', 'ok'); setTimeout(function () { location.reload(); }, 600); }
                            else W.toast('Не записано: нет прав', 'bad');
                        });
                    });
                });
                vCard.appendChild(addV);
            }
            root.appendChild(vCard);

            /* согласования */
            var sCard = W.el('div', 'sed-card');
            sCard.appendChild(W.el('h3', null, 'Согласование'));
            var st = steps.map(function (s) { return { status: W.val(s['Статус согласования']) }; });
            sCard.appendChild(W.el('div', 'sed-note', C.summaryLine(steps.map(function (s) {
                return { status: W.val(s['Статус согласования']), deadline: C.fromDmy(s['Срок ступени'] || '') };
            }), today)));
            steps.forEach(function (s) {
                var row = W.el('div', 'sed-step');
                var status = W.val(s['Статус согласования']);
                var dl = C.fromDmy(s['Срок ступени'] || '');
                var late = status === 'Ожидает' && dl && C.diffDays(dl, today) > 0;
                var mine = W.ctx.user && (s['Логин согласующего'] || '') === W.ctx.user;
                row.innerHTML = '<b>' + W.esc(W.val(s['Согласующий'])) + '</b>' +
                    (mine ? ' ' + W.badge('это вы', 'blue') : '') + ' · ' + W.badgeHtml(W.esc(status), W.statusKind(status)) +
                    (dl ? ' · срок ' + C.toDmy(dl) : '') +
                    (late ? ' ' + W.badgeHtml('просрочка ' + C.diffDays(dl, today) + ' ' + C.plural(C.diffDays(dl, today), 'день', 'дня', 'дней'), 'red') : '') +
                    (s['Ушло в мессенджер'] === 1 ? ' · в Telegram' : '') +
                    (s['Резолюция'] ? '<div class="sed-card-text">Резолюция: ' + W.esc(s['Резолюция']) + ' · ' + W.esc(s['Дата решения'] || '') + '</div>' : '');
                if (mine && status === 'Ожидает' && W.canWrite('Согласование')) {
                    var acts = W.el('div', 'sed-card-actions');
                    acts.appendChild(W.btn('Согласовать', 'btn-ok', function () {
                        W.set(s.id, { 'Статус согласования': 'Согласовано', 'Дата решения': C.toDmy(today) }).then(done);
                    }));
                    acts.appendChild(W.btn('Отклонить', 'btn-bad', function () {
                        W.ask('Отклонение ступени', 'Причина отклонения:', function (text) {
                            W.set(s.id, { 'Статус согласования': 'Отклонено', 'Дата решения': C.toDmy(today), 'Резолюция': text || '' }).then(done);
                        });
                    }));
                    row.appendChild(acts);
                }
                sCard.appendChild(row);
            });
            /* итог документа двигает тот, у кого WRITE на «Документ» без маски (руководитель, делопроизводитель) */
            if (W.canWrite('Документ') && steps.length) {
                var final = C.approvalStatus(st);
                var cur = W.val(doc['Статус документа']);
                if (final !== cur && final !== 'Черновик') {
                    sCard.appendChild(W.btn('Итог: пометить «' + final + '»', 'btn-primary', function () {
                        W.set(doc.id, { 'Статус документа': final }).then(function (res) {
                            if (res.status === 200) { W.toast('Статус документа: ' + final, 'ok'); setTimeout(function () { location.reload(); }, 600); }
                            else W.toast('Нет прав на смену статуса (обновит делопроизводитель)', 'bad');
                        });
                    }));
                }
            }
            root.appendChild(sCard);

            /* журнал доступа */
            var jCard = W.el('div', 'sed-card');
            jCard.appendChild(W.el('h3', null, 'Журнал доступа'));
            if (!journal.length) jCard.appendChild(W.el('div', 'sed-muted', 'Журнал пуст или закрыт ролью'));
            journal.slice(-10).reverse().forEach(function (j) {
                var row = W.el('div', 'sed-ver');
                row.innerHTML = W.badgeHtml(W.esc(W.val(j['Журнал доступа'])), 'muted') + ' ' + W.esc(W.val(j['Кто'])) +
                    ' · ' + W.esc(j['Когда'] || '');
                jCard.appendChild(row);
            });
            root.appendChild(jCard);
        });
    });
})();

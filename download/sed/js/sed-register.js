/* SED: Регистрация — входящие письма и форма регистрации документа с автономером. */
(function () {
    'use strict';
    var C = self.SedCore, W = self.Sed;

    W.mount(function () {
        return Promise.all([
            W.rows('Входящее письмо'),
            W.rows('Документ'),
            W.rows('Вид документа'), W.rows('Контрагент'), W.rows('Папка'), W.rows('Номенклатура дел'), W.rows('Сотрудник'),
            W.soft('object/' + W.tid('Настройки СЭД') + '/?JSON_OBJ&NAMED')
        ]).then(function (r) {
            var letters = r[0], docs = r[1], kinds = r[2], partners = r[3], folders = r[4], files = r[5], emps = r[6], settings = r[7][0] || {};
            var year = C.todayIso().slice(0, 4);
            var root = document.getElementById('sed-app');
            root.innerHTML = '';

            var head = W.el('div', 'sed-head');
            head.appendChild(W.el('h2', null, 'Регистрация'));
            var unreg = letters.filter(function (l) { return l['Зарегистрировано'] !== 1; });
            var env = { kinds: kinds, partners: partners, folders: folders, files: files, docs: docs, emps: emps, settings: settings, year: year };
            head.appendChild(W.badge(unreg.length + ' ' + C.plural(unreg.length, 'письмо', 'письма', 'писем') + ' не зарегистрировано', unreg.length ? 'red' : 'green'));
            root.appendChild(head);

            /* --- письма --- */
            var lCard = W.el('div', 'sed-card');
            lCard.appendChild(W.el('h3', null, 'Входящие письма'));
            if (!letters.length) lCard.appendChild(W.el('div', 'sed-muted', 'Писем нет'));
            letters.forEach(function (l) {
                var un = l['Зарегистрировано'] !== 1;
                var row = W.el('div', 'sed-card' + (un ? ' sed-card-late' : ''));
                row.className = 'sed-card' + (un ? ' sed-card-late' : '');
                row.innerHTML = '<b>' + W.esc(W.val(l['Входящее письмо'])) + '</b> · ' +
                    W.esc(l['Отправитель письма'] || '') + ' · ' + W.esc(l['Дата письма'] || '') +
                    ' ' + W.badgeHtml(un ? 'не зарегистрировано' : 'зарегистрировано', un ? 'red' : 'green');
                var acts = W.el('div', 'sed-card-actions');
                if (un && W.canWrite('Документ')) {
                    acts.appendChild(W.btn('Зарегистрировать документ', 'btn-primary', function () {
                        var form = buildForm({ partner: W.val(l['Контрагент']) }, env);
                        W.modal('Регистрация документа из письма', form);
                    }));
                }
                if (W.refId(l['Документ'])) {
                    acts.appendChild(W.btn('Открыть документ', 'btn-ghost', function () { W.openDoc(W.refId(l['Документ'])); }));
                }
                row.appendChild(acts);
                lCard.appendChild(row);
            });
            root.appendChild(lCard);

            /* --- форма регистрации --- */
            var nCard = W.el('div', 'sed-card');
            nCard.appendChild(W.el('h3', null, 'Новый документ'));
            nCard.appendChild(buildForm({}, env));
            root.appendChild(nCard);

            var note = W.el('div', 'sed-note', 'Автономер считает максимум по видимым номерам вида: ' +
                (C.autoNumberEnabled(settings) ? 'номер с кодом подразделения (переключатель «Автономер по подразделениям»)' : 'сквозная нумерация вида') +
                '. Обязательные поля — по переключателю «Обязательные реквизиты»: ' +
                (settings['Обязательные реквизиты у делопроизводителя'] === 1 ? 'у рядовых только базовые, полный набор у делопроизводителя' : 'полный набор у всех') + '.');
            root.appendChild(note);
        });

        function buildForm(preset, env) {
            var kinds = env.kinds, partners = env.partners, folders = env.folders, files = env.files, docs = env.docs, emps = env.emps, settings = env.settings, year = env.year;
            var form = W.el('div', 'sed-form');
            var val = {};
            var view = { kind: '', partner: preset.partner || '' };
            var seq = { name: '', date: C.todayIso(), folder: 'Договоры', file: '02. Договоры и хозяйственные соглашения', resp: W.ctx.user };
            var F = {};
            function sel(label, list, key, nameField, cur) {
                var row = W.el('div', 'sed-form-row');
                row.appendChild(W.el('label', null, label));
                var s = W.el('select', 'sed-input');
                list.forEach(function (o) {
                    var name = typeof o === 'string' ? o : W.val(o[nameField]);
                    var op = W.el('option', null, W.esc(name));
                    if (name === cur) op.selected = true;
                    s.appendChild(op);
                });
                s.onchange = function () { view[key] = s.value; };
                row.appendChild(s);
                form.appendChild(row);
                return s;
            }
            /* вид: автономер пересчитывается от вида */
            var kindSel = sel('Вид документа', kinds, 'kind', 'Вид документа', 'Договор');
            var numRow = W.el('div', 'sed-form-row');
            numRow.appendChild(W.el('label', null, 'Номер (авто)'));
            var numInp = W.el('input', 'sed-input');
            function renum() {
                var k = kinds.filter(function (o) { return W.val(o['Вид документа']) === view.kind; })[0] || kinds[0];
                numInp.value = C.nextDocNumber(docs, k ? W.val(k['Сокращение вида']) : '', +year,
                    C.autoNumberEnabled(settings) ? 'ADM' : '');
            }
            numRow.appendChild(numInp);
            form.appendChild(numRow);
            kindSel.onchange = renum;
            renum();

            function text(label, key, holder) {
                var row = W.el('div', 'sed-form-row');
                row.appendChild(W.el('label', null, label));
                var i = W.el('input', 'sed-input');
                i.placeholder = holder || '';
                i.oninput = function () { seq[key] = i.value; };
                row.appendChild(i);
                form.appendChild(row);
                return i;
            }
            var nameInp = text('Название', 'name', 'Кратко о документе');
            text('Дата документа (ДД.ММ.ГГГГ)', 'date');
            seq.date = C.toDmy(C.todayIso());

            var partnerSel = sel('Контрагент', partners, 'partner', 'Контрагент', view.partner);
            var folderSel = sel('Папка', folders, 'folder', 'Папка', 'Договоры');
            var fileSel = sel('Дело (номенклатура)', files, 'file', 'Номенклатура дел', '02. Договоры и хозяйственные соглашения');
            var respSel = sel('Ответственный', emps.map(function (e) { return W.val(e['Сотрудник']); }), 'resp', 'x', emps.length ? W.val(emps[0]['Сотрудник']) : '');

            var summary = W.el('textarea', 'sed-input');
            summary.rows = 3;
            summary.placeholder = 'Краткое содержание — по нему работает поиск по смыслу';
            form.appendChild(summary);
            var deadlineRow = text('Срок согласования (ДД.ММ.ГГГГ)', 'dl');

            var errBox = W.el('div', 'sed-note');
            form.appendChild(errBox);
            var go = W.btn('Зарегистрировать и направить на согласование', 'btn-primary', submit);
            form.appendChild(go);

            function submit() {
                var values = {
                    'Вид': view.kind, 'Контрагент': view.partner, 'Папка': view.folder, 'Дело': view.file,
                    'Название': seq.name, 'Дата документа': seq.date, 'Ответственный': view.resp,
                    'Краткое содержание': summary.value
                };
                var miss = C.missingRequired(values, W.ctx.role, {
                    clerkOnly: settings['Обязательные реквизиты у делопроизводителя'] === 1
                });
                errBox.innerHTML = miss.length
                    ? 'Не заполнено: ' + miss.map(function (m) { return '<b>' + W.esc(m) + ' </b>'; }).join(', ')
                    : '';
                if (miss.length) { W.toast('Заполните обязательные поля', 'bad'); return; }
                var fields = {
                    'Документ': seq.name, 'Номер документа': numInp.value, 'Вид': view.kind,
                    'Контрагент': view.partner || '', 'Папка': view.folder, 'Дело': view.file,
                    'Дата документа': C.fromDmy(seq.date), 'Дата регистрации': C.todayIso(),
                    'Статус документа': 'На согласовании', 'Ответственный': view.resp,
                    'Логин ответственного': W.ctx.user, 'Краткое содержание': summary.value
                };
                if (seq.dl) fields['Срок согласования'] = C.fromDmy(seq.dl);
                W.newRec('Документ', fields).then(function (res) {
                    if (res.status !== 200 || !res.body || !res.body.id) {
                        W.toast('Не записано: ' + JSON.stringify(res.body).slice(0, 90), 'bad');
                        return;
                    }
                    var docId = res.body.id;
                    var chain = Promise.resolve();
                    if (view.partner) {
                        chain = chain.then(function () {
                            return W.rows('Входящее письмо').then(function (ls) {
                                var letter = ls.filter(function (l) { return !W.refId(l['Документ']) && W.val(l['Контрагент']) === view.partner; })[0];
                                if (letter) return W.set(letter.id, { 'Документ': docId, 'Зарегистрировано': 1 });
                            });
                        });
                    }
                    chain.then(function () {
                        return W.newRec('Согласование', {
                            'Согласование': 'Ступень — ' + 'Волков Игорь Петрович',
                            'Документ': docId, 'Согласующий': 'Волков Игорь Петрович',
                            'Логин согласующего': 'rukovoditel',
                            'Статус согласования': 'Ожидает',
                            'Срок ступени': C.addDays(C.todayIso(), kinds.filter(function (o) { return W.val(o['Вид документа']) === view.kind; })[0] ? (W.val(kinds[0]['Срок по умолчанию']) || 14) : 14),
                            'Ушло в мессенджер': C.messengerEnabled(settings) ? 1 : -1
                        });
                    }).then(function (res2) {
                        if (res2.status !== 200) { W.toast('Документ создан, ступень не создана: нет прав', 'bad'); }
                        else if (C.messengerEnabled(settings)) W.toast('Задача отправлена в Telegram согласующему', 'ok');
                        W.toast('Зарегистрировано: ' + numInp.value, 'ok');
                        setTimeout(function () { W.openDoc(docId); }, 800);
                    });
                });
                return;
            }
            return form;
        }
    });
})();

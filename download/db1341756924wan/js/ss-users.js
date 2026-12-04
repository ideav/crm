/* СвойСтиль — Пользователи и доступ (для руководителя) */
(function () {
  var T = window.SS_T, esc = SS.esc;
  var box = document.getElementById('ss-users');
  var can = SS.canWrite(18);
  document.getElementById('ss-add-user').hidden = !can;
  var users = [], roles = [];
  var HIDE_ROLES = ['admin'];

  function load() {
    return Promise.all([SS.rows(18), SS.rows(42)]).then(function (res) {
      roles = res[1].filter(function (r) { return HIDE_ROLES.indexOf(r.name) < 0; });
      users = res[0].filter(function (u) { return u.name !== SS.db && HIDE_ROLES.indexOf(u.f['Роль']) < 0 && u.name !== 'guest'; });
      SS.table(box, { rows: users, onRowClick: can ? openUser : null, empty: 'Пользователей нет', columns: [
        { label: 'Логин', render: function (u) { return '<b>' + esc(u.name) + '</b>'; } }, { label: 'Имя', key: 'Имя' },
        { label: 'Роль', render: function (u) { return u.f['Роль'] === 'заблокирован' ? SS.chip('Пауза').replace('Пауза', 'заблокирован') : '<span class="ss-chip c-sand">' + esc(u.f['Роль']) + '</span>'; } },
        { label: 'Email', key: 'Email' }, { label: 'Телефон', key: 'Телефон' }, { label: 'Добавлен', key: 'Дата' }] });
    }).catch(function (e) { SS.fail(box, e); });
  }
  var ONLY = ['Роль', 'Имя', 'Email', 'Телефон', 'Password'];
  function opts(rec) {
    return { tableId: 18, record: rec, only: ONLY, nameLabel: 'Логин', labels: { 'Password': rec ? 'Новый пароль (оставьте пустым, чтобы не менять)' : 'Пароль', 'Имя': 'ФИО' },
      allowDelete: true, onSaved: load, onDeleted: load,
      beforeSave: function (vals) { if (!rec && !vals['Password']) { SS.toast('Задайте пароль', 'err'); return false; } if (!vals['Роль']) { SS.toast('Выберите роль', 'err'); return false; } } };
  }
  function openUser(u) {
    var o = opts(u); o.title = 'Пользователь ' + u.name;
    o.extra = function (wrap) {
      var blocked = roles.filter(function (r) { return r.name === 'заблокирован'; })[0];
      if (!blocked || u.f['Роль'] === 'заблокирован') return;
      var b = SS.el('<div class="ss-f-wide"><button class="ss-btn ss-btn-danger">Лишить доступа</button> <span class="ss-muted ss-small">роль сменится на «заблокирован», пароль будет сброшен</span></div>');
      b.querySelector('button').addEventListener('click', function (e) {
        e.preventDefault();
        SS.confirmBox('Лишить пользователя ' + u.name + ' доступа к приложению?', 'Лишить доступа').then(function (ok) {
          if (!ok) return;
          var pwd = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
          SS.update(18, u.id, { 'Роль': blocked.id, 'Password': pwd }).then(function () {
            document.querySelectorAll('.ss-overlay').forEach(function (x) { x.remove(); });
            SS.toast('Доступ пользователя ' + u.name + ' закрыт', 'ok'); load();
          }).catch(function (er) { SS.toast(er.message, 'err'); });
        });
      });
      wrap.appendChild(b);
    };
    SS.form(o);
  }
  document.getElementById('ss-add-user').addEventListener('click', function () { var o = opts(null); o.title = 'Новый пользователь'; SS.form(o); });
  load();
})();

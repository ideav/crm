/* LMS ideav.ru/courses: оболочка и hash-роутер (#/c/<курс>/<урок>, #/map, #/me, #/curator, #/meet/<курс>). */
(function () {
  'use strict';
  var A = window.LMSApp, E = A.el, D = A.data, L = window.LMS || {};
  var root, nav;

  function entry() {
    if (A.isGuest()) return '#/';
    if (!D.hasAnyProgress()) return '#/c/mini/00-start';
    var c = D.lastCourse() || D.course('mini');
    var l = c && D.firstOpen(c);
    return l ? '#/c/' + c.code + '/' + l.id : '#/map';
  }

  var lastOpen = null;
  function render() {
    if (A.cleanup) A.cleanup();
    var full = location.hash.replace(/^#/, ''), qi = full.indexOf('?');
    var h = qi < 0 ? full : full.slice(0, qi);
    A.query = new URLSearchParams(qi < 0 ? '' : full.slice(qi + 1));
    var m, prevOpen = lastOpen;
    lastOpen = h; // course_open — на вход в курс, а не на каждую перерисовку того же маршрута
    if (A.isGuest() && (h === '/me' || h === '/curator' || /^\/author(\/|$)/.test(h) && h !== '/author/help')) { location.replace('#/'); return; }
    if (!h || h === '/') { if (A.isGuest()) { root.innerHTML = ''; A.views.landing(root); return; } location.replace(entry()); return; }
    root.innerHTML = '';
    root.classList.remove('ld'); // лендинг снимает max-width у .lms-main — иначе каталог и курс без полей до перезагрузки (courses#198)
    [].forEach.call(nav.querySelectorAll('a'), function (a) { a.classList.toggle('on', a.getAttribute('href') === '#' + h.split('/').slice(0, 2).join('/')); });
    if (h === '/catalog') A.views.catalog(root);
    else if ((m = /^\/course\/([^/]+)$/.exec(h))) { if (h !== prevOpen && A.goal) A.goal('course_open', decodeURIComponent(m[1])); A.views.course(root, decodeURIComponent(m[1])); }
    else if (h === '/author') A.views.author(root);
    else if (h === '/author/help') A.views.authorHelp(root);
    else if ((m = /^\/author\/(\d+)(?:\/(\d+))?$/.exec(h))) A.views.authorCourse(root, m[1], m[2] || null);
    else if ((m = /^\/c\/([^/]+)\/([^/]+)$/.exec(h))) A.views.lesson(root, decodeURIComponent(m[1]), decodeURIComponent(m[2]));
    else if ((m = /^\/c\/([^\/]+)\/?$/.exec(h))) { var cc = D.course(decodeURIComponent(m[1])), fl = cc && (D.firstOpen(cc) || (cc.lessons || [])[0]); if (fl) location.replace('#/c/' + cc.code + '/' + fl.id); else location.replace('#/map'); return; }
    else if (h === '/map') A.views.map(root);
    else if (h === '/me') A.views.me(root);
    else if (h === '/curator') A.views.curator(root);
    else if (h === '/meet') A.views.meetGuest(root);
    else if ((m = /^\/meet\/([^/]+)$/.exec(h))) A.views.meet(root, decodeURIComponent(m[1]));
    else root.appendChild(E('p', { class: 'lms-empty', text: 'Страница не найдена.' }));
    if (!/^\/c\//.test(h)) { var sh = document.getElementById('lms-shell'); if (sh) sh.scrollTop = 0; else window.scrollTo(0, 0); }
  }
  A.route = render;

  function start() {
    var app = document.getElementById('lms-app');
    if (A.isGuest()) A.rememberAff();
    // вернулись из Яндекса, кука кабинета есть, а страница гостевая: один раз повторяем запрос (courses#176)
    if (A.isGuest() && A.cabinetSessionAlive()) {
      var k = 'lms-sso-retry', tried = A.store.get(k);
      if (!tried || Date.now() - Number(tried) > 60000) { A.store.set(k, String(Date.now())); location.reload(); return; }
    }
    nav = A.isGuest() ? E('nav', { class: 'lms-nav' }, [E('a', { class: 'brand', href: '#/' }, [E('span', { class: 'dot' }), 'Курсы Интеграм']),
      E('div', { class: 'links' }, [E('a', { href: '#/catalog', text: 'Каталог' })]),
      E('button', { class: 'btn btn-primary nav-login', type: 'button', text: 'Войти', onclick: A.loginYandex })]) : E('nav', { class: 'lms-nav' }, [E('a', { class: 'brand', href: '#/' }, [E('span', { class: 'dot' }), 'Курсы Интеграм']),
      E('div', { class: 'links' }, [E('a', { href: '#/map', text: 'Карта' }), E('a', { href: '#/catalog', text: 'Каталог' }), E('a', { href: '#/author', text: 'Автор' }), E('a', { href: '#/me', text: 'Кабинет' }),
        A.isCurator() ? E('a', { href: '#/curator', text: 'Куратор' }) : null,
        A.isAdmin() ? E('a', { href: '/' + L.z + '/dict', target: '_self', text: 'Интерфейс базы' }) : null]),
      E('span', { class: 'who', text: A.whoLabel() }),
      E('button', { class: 'btn nav-logout', type: 'button', text: 'Выйти', onclick: A.logout })]);
    root = E('main', { class: 'lms-main' });
    app.innerHTML = '';
    app.appendChild(nav); app.appendChild(root);
    root.appendChild(E('p', { class: 'lms-empty', text: 'Загрузка…' }));
    D.init().then(function () {
      // Цель course_signup (счётчик 114076360): вошедший человек впервые открыл портал и ещё ничего не проходил.
      // Без входа не срабатывает, а вход — через Яндекс или почту с капчей и подтверждением, поэтому боты и
      // клики её не дают. Один раз на человека в этом браузере. Платная цель кампаний мини-курса в Директе.
      if (!A.isGuest() && !D.hasAnyProgress()) {
        var sk = 'lms-signup-goal-' + (A.myId() || L.user || '');
        if (!A.store.get(sk)) { A.store.set(sk, String(Date.now())); A.goal('course_signup', 'mini'); }
      }
      window.addEventListener('hashchange', render);
      render();
    }, function (e) {
      root.innerHTML = '';
      root.appendChild(E('div', { class: 'card' }, [E('h2', { text: 'Не удалось загрузить данные' }), E('p', { class: 'muted', text: String(e.message || e) }),
        E('button', { class: 'btn', type: 'button', text: 'Повторить', onclick: function () { location.reload(); } })]));
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

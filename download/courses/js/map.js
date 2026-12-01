/* LMS: карта курсов (#/map). */
(function () {
  'use strict';
  var A = window.LMSApp, E = A.el, D = A.data;
  A.views = A.views || {};

  function status(course, l) {
    if (D.isDone(course.code, l.id)) return 'done';
    return D.progress[course.code + '/' + l.id] ? 'open' : 'new';
  }
  var LABEL = { done: 'Пройден', open: 'В процессе', new: '' };

  // Возврат со страницы оплаты Точки: ?paid=<код> / ?payfail=<код> (courses-pay.php, courses#92);
  // ?promofail=<код> — промокод со скидкой не подошёл при создании оплаты (ideav/crm#5781)
  function payReturn() {
    // &why=admin|login — оплата не создана из-за входа (ideav/courses#214)
    var m = /[?&](paid|payfail|promofail)=([a-z0-9_-]+)/.exec(location.search), w = /[?&]why=(admin|login)(?:&|#|$)/.exec(location.search);
    return m ? { ok: m[1] === 'paid', promo: m[1] === 'promofail', code: m[2], why: m[1] === 'payfail' && w ? w[1] : '' } : null;
  }
  var payWait = 0, paidSent = {};
  // Цель course_paid — один раз за вкладку: флаг в модуле (перерисовки раз в 3 с) и в sessionStorage (перезагрузка той же вкладки)
  function paidGoal(code) {
    if (paidSent[code]) return;
    paidSent[code] = 1;
    var k = 'lms-goal-paid-' + code;
    try { if (sessionStorage.getItem(k)) return; sessionStorage.setItem(k, '1'); } catch (e) { /* без sessionStorage хватает флага модуля */ }
    if (A.goal) A.goal('course_paid', code);
  }
  function payBanner(root) {
    var r = payReturn(), c = r && D.course(r.code);
    if (!r) return;
    // Точка возвращает на ?paid= только после успешной оплаты
    if (r.ok) paidGoal(r.code);
    if (r.promo) {
      root.appendChild(E('p', { class: 'card warn', text: 'Промокод не подошёл' + (c ? ' к курсу «' + c.title + '»' : '') + ': срок истёк или места закончились. Оплата не создана.' }));
      return;
    }
    if (r.why === 'admin') { // системный admin — не ученик: доступ выдать некому
      root.appendChild(E('div', { class: 'card warn' }, [E('p', { text: 'Вы вошли системным пользователем admin — у него нет учётной записи ученика, и открыть ему курс' + (c ? ' «' + c.title + '»' : '') + ' нельзя. Выйдите и войдите своим пользователем (по почте или через Яндекс), затем нажмите «Оплатить».' }),
        E('div', { class: 'row' }, [E('button', { class: 'btn btn-primary', type: 'button', text: 'Выйти', onclick: function () { A.logout(); } })])]));
      return;
    }
    if (r.why === 'login') {
      root.appendChild(E('div', { class: 'card warn' }, [E('p', { text: 'Войдите, чтобы оплатить курс' + (c ? ' «' + c.title + '»' : '') + ': доступ откроется вашему пользователю.' }),
        E('div', { class: 'row' }, A.loginButtons())]));
      return;
    }
    if (!r.ok) {
      root.appendChild(E('p', { class: 'card warn', text: 'Оплата не прошла' + (c ? ' («' + c.title + '»)' : '') + '. Попробуйте ещё раз или напишите в поддержку.' }));
      return;
    }
    if (c && D.hasAccess(c)) {
      root.appendChild(E('p', { class: 'card good', text: 'Оплата получена, курс «' + c.title + '» открыт.' }));
      return;
    }
    // доступ выдаёт вебхук Точки — обычно через несколько секунд после оплаты
    root.appendChild(E('p', { class: 'card good', text: 'Оплата получена. Открываем доступ к курсу — это займёт до минуты, страница обновится сама.' }));
    if (payWait++ < 20) setTimeout(function () { D.init().then(function () { A.route(); }); }, 3000);
  }

  A.views.map = function (root) {
    root.appendChild(E('h1', { class: 'page-title', text: 'Карта курсов' }));
    payBanner(root);
    root.appendChild(E('p', { class: 'muted' }, ['Больше курсов — в ', E('a', { href: '#/catalog', text: 'каталоге' }), '.']));
    D.myCourses().forEach(function (c) {
      var access = D.hasAccess(c), ls = c.lessons || [];
      var doneN = ls.filter(function (l) { return D.isDone(c.code, l.id); }).length;
      var card = E('section', { class: 'card course' + (access ? '' : ' locked') }, [
        E('div', { class: 'course-head' }, [E('h2', {}, [E('a', { href: '#/course/' + encodeURIComponent(c.code), class: 'course-link', text: c.title })]),
          access && !A.isGuest() ? E('a', { class: 'btn btn-sm', href: '#/meet/' + encodeURIComponent(c.code), text: 'Встречи' }) : null,
          E('span', { class: 'badge', text: access ? 'Пройдено: ' + doneN + ' из ' + ls.length : (c.price ? 'Закрыт · ' + c.price + ' ₽' : 'Закрыт') })])]);
      if (!access) {
        if (A.isGuest()) { card.appendChild(E('p', { class: 'muted', text: 'Войдите, чтобы получить доступ к курсу.' })); card.appendChild(E('div', { class: 'row' }, A.loginButtons())); }
        var req = A.isGuest() ? null : D.requests.filter(function (r) { return r['Курс'] === c.code && A.refId(r['Пользователь']) === D.uid; })[0];
        if (!A.isGuest() && c.price) card.appendChild(E('div', { class: 'row' }, [E('a', { class: 'btn btn-primary', href: '/courses-pay.php?course=' + encodeURIComponent(c.code),
          onclick: function () { if (A.goal) A.goal('course_pay_click', c.code); }, text: 'Оплатить ' + Number(c.price).toLocaleString('ru-RU') + ' ₽' })]));
        if (!A.isGuest()) card.appendChild(E('p', { class: 'muted', text: 'Курс откроется сразу после оплаты картой или СБП. Если у вас есть промокод — введите его, и курс откроется сразу.' }));
        if (req && req['Статус'] !== 'reject') {
          card.appendChild(E('p', { class: 'good', text: req['Статус'] === 'done' ? 'Заявка обработана — обновите страницу.' : D.requestNote }));
        } else if (!A.isGuest()) card.appendChild(promoForm(c));
      }
      var list = E('ol', { class: 'lessons' }, ls.map(function (l) {
        var s = status(c, l);
        var inner = [E('span', { class: 'ln', text: /^(Урок|Модуль|Кейс|Практикум)\s*[0-9П]/i.test(l.title || '') ? '' : String(l.n || '') }), E('span', { class: 'lt', text: l.title }), E('span', { class: 'ls', text: LABEL[s] })];
        var gate = access && D.gateFor(c, l.id, false);
        if (gate) return E('li', { class: 'l-' + s + ' l-gated', title: 'Сначала выполните задание в уроке «' + gate.title + '»' }, [E('span', { class: 'l-lock', 'aria-disabled': 'true' },
          inner.slice(0, 2).concat([E('span', { class: 'ls', text: '🔒 Сначала: ' + gate.title })]))]);
        return E('li', { class: 'l-' + s }, [access ? E('a', { href: '#/c/' + c.code + '/' + l.id }, inner) : E('span', { class: 'l-lock' }, inner)]);
      }));
      card.appendChild(list);
      root.appendChild(card);
    });
  };

  function promoForm(c) {
    var inp = E('input', { class: 'inp', type: 'text', placeholder: 'Промокод', autocomplete: 'off' });
    var msg = E('span', { class: 'muted' });
    var btn = E('button', { class: 'btn btn-primary', type: 'button', text: 'Ввести промокод' });
    btn.addEventListener('click', function () {
      if (!inp.value.trim()) { msg.textContent = 'Введите промокод'; return; }
      btn.disabled = true;
      msg.textContent = '';
      D.redeemPromo(c.code, inp.value.trim()).then(function (r) {
        if (r.ok && r.status === 'discount') { // скидка (ideav/crm#5781): курс откроет оплата по цене со скидкой
          var rub = function (v) { return Number(v).toLocaleString('ru-RU') + ' ₽'; };
          msg.textContent = 'Скидка ' + r.discount + '%: ' + rub(r.price) + ' вместо ' + rub(r.full) + '. ';
          msg.appendChild(E('a', { class: 'btn btn-primary', href: '/courses-pay.php?course=' + encodeURIComponent(c.code) + '&promo=' + encodeURIComponent(r.code),
            onclick: function () { if (A.goal) A.goal('course_pay_click', c.code); }, text: 'Оплатить ' + rub(r.price) }));
          btn.disabled = false;
          return;
        }
        if (r.ok) { A.route(); return; } // открыто (granted/already) или заявка (requested)
        msg.textContent = D.PROMO_MSG[r.error] || D.PROMO_MSG.server; btn.disabled = false;
      }, function () { msg.textContent = D.PROMO_MSG.server; btn.disabled = false; });
    });
    return E('div', { class: 'row promo' }, [inp, btn, msg]);
  }
  A.promoForm = promoForm; // и на странице курса (catalog.js)
})();

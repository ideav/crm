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
          access && !A.isGuest() && (window.LMS || {}).meet ? E('a', { class: 'btn btn-sm', href: '#/meet/' + encodeURIComponent(c.code), text: 'Встречи' }) : null,
          E('span', { class: 'badge', text: access ? 'Пройдено: ' + doneN + ' из ' + ls.length : (c.price ? 'Закрыт · ' + c.price + ' ₽' : 'Закрыт') })])]);
      if (!access) {
        if (A.isGuest()) {
          if (c.price && !c.free && !c.payUrl && !A.core) card.appendChild(guestPay(c)); // на ai.ideav.online (core.html) courses-pay.php нет
          card.appendChild(E('p', { class: 'muted', text: c.price ? 'Уже есть учётная запись — войдите:' : 'Войдите, чтобы получить доступ к курсу.' }));
          card.appendChild(E('div', { class: 'row' }, A.loginButtons()));
        }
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

  // Оплата гостем без регистрации (ideav/courses#214): почта, телефон по желанию, согласие, капча →
  // POST /courses-pay.php. Сервер заводит учётную запись по почте, входит в неё и отдаёт ссылку оплаты;
  // известная почта — {error:'exists'}: войти. Ключ капчи — публичный, как на start.html.
  var CAPTCHA_KEY = 'ysc1_2EhhILbwBUoENgVrsbujEEPhih5dgPfh4Rs2WfImcd89ae95';
  var GUEST_MSG = {
    email: 'Проверьте адрес почты.', phone: 'Проверьте номер телефона или оставьте поле пустым.', agree: 'Нужно согласие с правилами.',
    captcha: 'Подтвердите, что вы не робот.', course: 'Этот курс сейчас не продаётся.', origin: 'Откройте страницу курса заново и повторите.',
    pay: 'Не удалось создать оплату. Попробуйте ещё раз или напишите в поддержку.'
  };
  function withCaptcha(fn) {
    if (window.smartCaptcha) return fn();
    var s = document.createElement('script');
    s.src = 'https://smartcaptcha.yandexcloud.net/captcha.js';
    s.addEventListener('load', fn);
    document.head.appendChild(s);
  }
  function guestPay(c) {
    var box = E('div', { class: 'guest-pay' });
    var open = E('button', { class: 'btn btn-primary', type: 'button', text: 'Оплатить ' + A.priceText(c) + ' без регистрации' });
    open.addEventListener('click', function () {
      if (A.goal) A.goal('course_pay_click', c.code);
      open.disabled = true;
      var email = E('input', { class: 'inp', type: 'email', placeholder: 'Почта — на неё придут чек и пароль', autocomplete: 'email', required: true });
      var phone = E('input', { class: 'inp', type: 'tel', placeholder: 'Телефон (по желанию)', autocomplete: 'tel' });
      var agree = E('input', { type: 'checkbox' });
      var cap = E('div', { class: 'guest-captcha' });
      var msg = E('p', { class: 'muted small' });
      var pay = E('button', { class: 'btn btn-primary', type: 'button', text: 'Оплатить ' + A.priceText(c) });
      var token = '', widget = null;
      withCaptcha(function () {
        widget = window.smartCaptcha.render(cap, { sitekey: CAPTCHA_KEY, callback: function (t) { token = t; } });
      });
      pay.addEventListener('click', function () {
        var em = (email.value || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { msg.textContent = GUEST_MSG.email; return; }
        if (!agree.checked) { msg.textContent = GUEST_MSG.agree; return; }
        if (!token) { msg.textContent = GUEST_MSG.captcha; return; }
        pay.disabled = true;
        msg.textContent = 'Создаём оплату…';
        var fd = new FormData();
        fd.append('course', c.code); fd.append('email', em); fd.append('phone', (phone.value || '').trim());
        fd.append('agree', '1'); fd.append('smart-token', token);
        fetch('/courses-pay.php', { method: 'POST', body: fd, credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (d) {
          if (d && d.redirect && !d.error) { location.href = d.redirect; return; }
          var err = (d && d.error) || 'pay';
          token = '';
          if (widget != null && window.smartCaptcha.reset) window.smartCaptcha.reset(widget);
          pay.disabled = false;
          if (err === 'exists') {
            msg.textContent = 'Эта почта уже зарегистрирована на ideav.ru. Войдите — и оплатите курс из своего кабинета.';
            msg.appendChild(E('span', { class: 'row' }, A.loginButtons()));
            return;
          }
          msg.textContent = GUEST_MSG[err] || GUEST_MSG.pay;
        }, function () { pay.disabled = false; msg.textContent = GUEST_MSG.pay; });
      });
      box.appendChild(E('div', { class: 'guest-pay-form' }, [email, phone,
        E('label', { class: 'small' }, [agree, ' Согласен с ', E('a', { href: '/terms.html', target: '_blank', text: 'правилами использования' }),
          ' и ', E('a', { href: '/privacy.html', target: '_blank', text: 'политикой конфиденциальности' })]),
        cap, pay, msg,
        E('p', { class: 'muted small', text: 'Учётная запись создастся по почте, пароль придёт письмом. Курс откроется сразу после оплаты.' })]));
    });
    box.appendChild(open);
    return box;
  }
  A.guestPay = guestPay; // и на странице курса (catalog.js)
})();

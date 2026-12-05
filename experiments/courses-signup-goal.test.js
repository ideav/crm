// Цель course_signup портала курсов (счётчик 114076360): платная цель кампаний мини-курса в Директе
// после отказа от GetCourse. Ставится один раз, когда вошедший человек впервые открыл портал и ещё
// ничего не проходил; гостю и ученику с прогрессом — никогда.
// rules: none (defect #5932)
// Run with: node experiments/courses-signup-goal.test.js
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(process.env.LMS_JS || path.join(__dirname, '..', 'download', 'courses', 'js', 'lms.js'), 'utf8');

function el() {
  return { kids: [], set innerHTML(v) { this.kids = []; }, appendChild(k) { this.kids.push(k); return k; },
    querySelectorAll: () => [], getAttribute: () => null, classList: { add() {}, remove() {}, contains: () => false, toggle() {} } };
}

// Запускает оболочку портала с заданным пользователем и хранилищем; возвращает список поставленных целей.
function boot({ guest, progress, user = 'my42', storage = {} }) {
  const goals = [], app = el();
  const A = {
    el: () => el(),
    data: { init: () => ({ then: (ok) => ok() }), course: () => null, hasAnyProgress: () => progress, lastCourse: () => null, firstOpen: () => null },
    isGuest: () => guest, cabinetSessionAlive: () => false, rememberAff() {},
    store: { get: (k) => (k in storage ? storage[k] : null), set: (k, v) => { storage[k] = v; } },
    myId: () => (/^my(\d+)$/.exec(user) || [])[1] || null,
    isCurator: () => false, isAdmin: () => false, whoLabel: () => '', loginYandex() {}, logout() {},
    goal: (name, code) => goals.push([name, code]),
    views: { landing() {}, catalog() {}, course() {}, lesson() {}, map() {} },
  };
  const ctx = { window: { LMSApp: A, LMS: { user }, addEventListener() {}, scrollTo() {} }, location: { hash: '#/c/mini/00-start', replace() {}, reload() {} },
    URLSearchParams, document: { readyState: 'complete', getElementById: (id) => (id === 'lms-app' ? app : null), addEventListener() {} } };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return goals.filter((g) => g[0] === 'course_signup');
}

assert.deepStrictEqual(boot({ guest: true, progress: false }), [], 'гость цель не ставит');
assert.deepStrictEqual(boot({ guest: false, progress: true }), [], 'ученик с прогрессом цель не ставит');

const storage = {};
assert.deepStrictEqual(boot({ guest: false, progress: false, storage }), [['course_signup', 'mini']], 'новый вошедший ставит цель');
assert.deepStrictEqual(boot({ guest: false, progress: false, storage }), [], 'повторное открытие в том же браузере — без цели');
assert.deepStrictEqual(boot({ guest: false, progress: false, user: 'my43', storage }), [['course_signup', 'mini']], 'другой человек в том же браузере — своя цель');
console.log('ok');

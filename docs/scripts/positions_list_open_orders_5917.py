#!/usr/bin/env python3
# issue #5917: отчёт positions_list (запрос 8409) отдаёт позиции только незакрытых заказов
# и сортирует их от новых заказов к старым.
#
# ЧТО МЕНЯЕМ в определении отчёта:
#   1. колонка «Статус заказа» (реквизит 16316): псевдоним ord_status, скрытая;
#   2. вычисляемая колонка order_open = статус не «Выполнен» и не «Отменён», фильтр «от» = 1,
#      скрытая: строки закрытых заказов отчёт не отдаёт (заказ без статуса — открыт);
#   3. сортировка: order_id (id заказа) по убыванию — первым ключом; у order_no сортировку
#      снимаем (это текст: «999» шёл бы после «7246»); position_due_date остаётся вторым ключом.
# Планировщик берёт отчёт с LIMIT (atex-schema.js, LIMITS.positionsList): при сортировке от
# новых заказов лимит отрезает самые старые, а ответ ровно в лимит планировщик показывает
# ошибкой.
#
# Скрипт идемпотентный: печатает БЫЛО/СТАЛО по каждому полю и пишет только расхождения.
# Запуск:
#   TOKEN=<X-Authorization> DB=https://ideav.ru/ateh1 python3 docs/scripts/positions_list_open_orders_5917.py
#   ... --apply      — записать

import os, sys, json, urllib.request, urllib.parse

DB = os.environ.get('DB', 'https://ideav.ru/ateh').rstrip('/')
TOKEN = os.environ.get('TOKEN', '')
APPLY = '--apply' in sys.argv
REPORT = 'positions_list'
REQ_ORDER_STATUS = '16316'          # «Статус заказа» у «Заказа» (1075)
CLOSED = ('Выполнен', 'Отменён')
# Поля колонки запроса (тип 28) в порядке JSON_DATA: значение = источник (t28), дальше реквизиты.
FIELDS = ['28', '100', '101', '102', '103', '104', '105', '106', '107', '84', '109', '72', '132']
XSRF = ''


def _req(method, path, fields=None):
    data = urllib.parse.urlencode(fields).encode() if fields is not None else None
    headers = {'X-Authorization': TOKEN, 'Accept': 'application/json'}
    r = urllib.request.Request(DB + '/' + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(r, timeout=300) as resp:
        return json.loads(resp.read().decode('utf-8', 'replace'))


def post(path, fields):
    f = dict(fields)
    f['token'] = TOKEN
    f['_xsrf'] = XSRF
    resp = _req('POST', path, f)
    err = resp[0].get('error') if isinstance(resp, list) and resp and isinstance(resp[0], dict) else None
    if isinstance(resp, dict) and resp.get('error'):
        err = resp['error']
    if err:
        raise SystemExit('%s: %s' % (path, err))
    return resp


def columns(qid):
    rows = _req('GET', 'object/28?JSON_DATA=1&F_U=%s&LIMIT=0,500' % qid)
    out = []
    for r in rows:
        vals = (r.get('r') or []) + [''] * len(FIELDS)
        out.append({'id': str(r['i']), 'f': dict(zip(FIELDS, vals[:len(FIELDS)]))})
    return out


def find(cols, **want):
    for c in cols:
        if all(c['f'].get(k) == v for k, v in want.items()):
            return c
    return None


def main():
    global XSRF
    if not TOKEN:
        raise SystemExit('нужен TOKEN=<X-Authorization>')
    qid = next((str(r['i']) for r in _req('GET', 'object/22?JSON_DATA=1&LIMIT=0,1000')
                if (r.get('r') or [''])[0] == REPORT), None)
    if not qid:
        raise SystemExit('нет запроса %s' % REPORT)
    cols = columns(qid)
    open_formula = "COALESCE(ord_status, '') NOT IN (%s)" % ', '.join("'%s'" % s for s in CLOSED)

    # (колонка или None, поля, которые должны быть) — None означает «создать»
    plan = []
    status_col = find(cols, **{'28': REQ_ORDER_STATUS})
    plan.append(('статус заказа', status_col, {'28': REQ_ORDER_STATUS, '100': 'order_status',
                                                '101': 'ord_status', '107': '1'}))
    open_col = find(cols, **{'100': 'order_open'})
    plan.append(('заказ открыт', open_col, {'28': '0', '100': 'order_open', '101': open_formula,
                                            '102': '1', '107': '1'}))
    order_no = find(cols, **{'100': 'order_no'})
    order_id = find(cols, **{'100': 'order_id'})
    if not order_no or not order_id:
        raise SystemExit('в %s нет колонки order_no или order_id' % REPORT)
    plan.append(('order_no: снять сортировку', order_no, {'109': ''}))
    plan.append(('order_id: сортировка по убыванию', order_id, {'109': '-1'}))

    print('=== #5917: %s (запрос %s) в %s ===' % (REPORT, qid, DB))
    todo = []
    for title, col, want in plan:
        if col is None:
            print('  %-34s НЕТ → создать: %s' % (title, json.dumps(want, ensure_ascii=False)))
            todo.append((col, want))
            continue
        diff = {k: v for k, v in want.items() if col['f'].get(k, '') != v}
        for k, v in want.items():
            print('  %-34s колонка %s t%s: БЫЛО %r → СТАЛО %r%s' % (
                title, col['id'], k, col['f'].get(k, ''), v, '' if k in diff else ' (уже)'))
        if diff:
            todo.append((col, diff))
    if not todo:
        print('  всё уже на месте')
        return
    if not APPLY:
        print('\nDRY-RUN. Записать: добавьте --apply')
        return

    XSRF = _req('GET', 'xsrf?JSON').get('_xsrf', '')
    if not XSRF:
        raise SystemExit('не получен _xsrf — POST будет отвергнут')
    for col, fields in todo:
        if col is None:
            body = {'up': qid}
            body.update({'t%s' % k: v for k, v in fields.items()})
            resp = post('_m_new/28?JSON&up=%s' % qid, body)
            print('  создана колонка', resp.get('id') if isinstance(resp, dict) else resp)
        else:
            post('_m_set/%s?JSON' % col['id'], {'t%s' % k: v for k, v in fields.items()})
            print('  записана колонка', col['id'], fields)


if __name__ == '__main__':
    main()

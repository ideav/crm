#!/usr/bin/env python3
# issue #5912: в отчёте orders_list — признак «заказ открыт» для планировщика.
#
# orders_list читают двое: экран «Заказы» (orders.js, нужны и закрытые заказы — фильтр по статусу
# там свой) и автозакрытие планировщика (нужны только открытые). Поэтому отчёт не режем, а
# добавляем две скрытые колонки, как в positions_list (#5917):
#   1. «Статус заказа» (реквизит 16316) с псевдонимом ord_status (видимая order_status псевдонима
#      не имеет, менять её не трогаем — на ней фильтр экрана «Заказы»);
#   2. вычисляемая order_open = 1, если статус не «Выполнен» и не «Отменён» (пустой — открыт),
#      без постоянного фильтра. Планировщик просит отчёт с FR_order_open=1.
#
# Скрипт идемпотентный: печатает БЫЛО/СТАЛО и пишет только расхождения; после записи сверяет
# число строк с FR_order_open=1 и без него.
#   TOKEN=<X-Authorization> DB=https://ideav.ru/ateh1 python3 -X utf8 docs/scripts/orders_list_open_flag_5912.py [--apply]

import os, sys, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import positions_list_open_orders_5917 as m

REPORT = 'orders_list'


def main():
    m.DB = os.environ.get('DB', 'https://ideav.ru/ateh').rstrip('/')
    m.TOKEN = os.environ.get('TOKEN', '')
    if not m.TOKEN:
        raise SystemExit('нужен TOKEN=<X-Authorization>')
    qid = next((str(r['i']) for r in m._req('GET', 'object/22?JSON_DATA=1&LIMIT=0,1000')
                if (r.get('r') or [''])[0] == REPORT), None)
    if not qid:
        raise SystemExit('нет запроса %s' % REPORT)
    cols = m.columns(qid)
    formula = "IF(COALESCE(ord_status, '') NOT IN (%s), 1, 0)" % ', '.join("'%s'" % s for s in m.CLOSED)
    plan = [
        ('статус заказа (псевдоним)', m.find(cols, **{'100': 'order_status_alias'}),
         {'28': m.REQ_ORDER_STATUS, '100': 'order_status_alias', '101': 'ord_status', '107': '1'}),
        ('заказ открыт', m.find(cols, **{'100': 'order_open'}),
         {'28': '0', '100': 'order_open', '101': formula, '107': '1'}),
    ]
    print('=== #5912: %s (запрос %s) в %s ===' % (REPORT, qid, m.DB))
    todo = []
    for title, col, want in plan:
        if col is None:
            print('  %-28s НЕТ → создать: %s' % (title, json.dumps(want, ensure_ascii=False)))
            todo.append((col, want))
            continue
        diff = {k: v for k, v in want.items() if col['f'].get(k, '') != v}
        for k, v in want.items():
            print('  %-28s колонка %s t%s: БЫЛО %r → СТАЛО %r%s' % (
                title, col['id'], k, col['f'].get(k, ''), v, '' if k in diff else ' (уже)'))
        if diff:
            todo.append((col, diff))
    if todo and '--apply' not in sys.argv:
        print('\nDRY-RUN. Записать: добавьте --apply')
        return
    if todo:
        m.XSRF = m._req('GET', 'xsrf?JSON').get('_xsrf', '')
        if not m.XSRF:
            raise SystemExit('не получен _xsrf — POST будет отвергнут')
        for col, fields in todo:
            if col is None:
                body = {'up': qid}
                body.update({'t%s' % k: v for k, v in fields.items()})
                resp = m.post('_m_new/28?JSON&up=%s' % qid, body)
                print('  создана колонка', resp.get('id') if isinstance(resp, dict) else resp)
            else:
                m.post('_m_set/%s?JSON' % col['id'], {'t%s' % k: v for k, v in fields.items()})
                print('  записана колонка', col['id'], fields)
    else:
        print('  всё уже на месте')
    rows = m._req('GET', 'report/%s?JSON_KV&LIMIT=0,100000' % REPORT)
    open_rows = m._req('GET', 'report/%s?JSON_KV&LIMIT=0,100000&FR_order_open=1' % REPORT)
    closed = sum(1 for r in rows if (r.get('order_status') or '') in m.CLOSED)
    bad = sum(1 for r in open_rows if (r.get('order_status') or '') in m.CLOSED)
    print('  строк: всего %d, закрытых заказов %d; с FR_order_open=1 — %d (закрытых среди них %d)'
          % (len(rows), closed, len(open_rows), bad))
    if len(open_rows) != len(rows) - closed or bad:
        raise SystemExit('FR_order_open=1 отдаёт не то, что ожидалось')


if __name__ == '__main__':
    main()

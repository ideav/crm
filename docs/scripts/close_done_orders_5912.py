#!/usr/bin/env python3
# issue #5912: закрыть заказы, у которых готовы все задания: резки, втулки и упаковка.
#
# Заказ закрывается (Статус заказа 16316 = «Выполнен»), если одновременно:
#   1. у каждой позиции заказа есть резка, и у каждой резки заказа заполнено «Закончено»
#      (`cut_end_date` отчёта cut_planning);
#   2. [выключено, CHECK_SLEEVES=1 — включить] у каждой «Задачи на втулки» позиций заказа заполнено «Закончено» (`finished` отчёта
#      sleeve_tasks); задачи на готовые втулки (`sleeve_ready`) не считаются — их не режут (#3340);
#   3. у каждой «Партии ГП» резок заказа «Упаковано шт» не меньше «Кол-во факт»
#      (отчёт gp_pack, колонки gp_fact / gp_packed — их добавляет режим --report);
# и последняя резка заказа закончена больше MIN_AGE_DAYS дней назад: самое позднее «Закончено» его
# резок раньше сегодняшнего дня минус MIN_AGE_DAYS. Закрытый заказ уходит из positions_list (#5917),
# а планировщик показывает прошлое за месяц: заказ, законченный в этом месяце, должен остаться
# видимым (решение владельца 06.12.2026). Дата «Закончено» не читается — заказ не закрываем.
# Резка, обслуживающая несколько заказов, держит открытыми их все, пока не закончена.
#
# Запуск:
#   TOKEN=<X-Authorization> DB=https://ideav.ru/ateh1 python3 -X utf8 docs/scripts/close_done_orders_5912.py --report          # dry-run колонок gp_pack
#   ... --report --apply      — добавить колонки в gp_pack
#   ...                       — dry-run: список заказов к закрытию и причины, почему остальные открыты
#   ... --apply               — записать статус «Выполнен»
#   ... --reopen [--apply]    — снять «Выполнен» с заказов, чья последняя резка закончена менее
#                               MIN_AGE_DAYS дней назад (откат закрытий по старому правилу; до
#                               фильтра orders_list по статусу — иначе закрытых в отчёте нет)
# Переменные: MIN_AGE_DAYS (по умолчанию 30), ONLY=<id заказа,…> — ограничить список.

import os, sys, json, time, datetime, urllib.request, urllib.parse
from collections import defaultdict

DB = os.environ.get('DB', 'https://ideav.ru/ateh').rstrip('/')
TOKEN = os.environ.get('TOKEN', '')
APPLY = '--apply' in sys.argv
REPORT_MODE = '--report' in sys.argv
REOPEN = '--reopen' in sys.argv
MIN_AGE_DAYS = int(os.environ.get('MIN_AGE_DAYS', '30'))
ONLY = set(x for x in os.environ.get('ONLY', '').split(',') if x)
# Условие по втулкам выключено по решению владельца (чат 05.12.2026): резку не закончить без
# готовых втулок — их не на что мотать. Вернуть: CHECK_SLEEVES=1.
CHECK_SLEEVES = os.environ.get('CHECK_SLEEVES', '0') == '1'
REQ_ORDER_STATUS = '16316'
STATUS_DONE = 'Выполнен'
CLOSED = ('Выполнен', 'Отменён')
GP_PACK_COLUMNS = [            # (t28 источник, t100 имя в отчёте)
    ('70573', 'gp_fact'),      # «Кол-во факт» Партии ГП
    ('673786', 'gp_packed'),   # «Упаковано шт»
    ('70577', 'gp_order_id'),  # «ID заказа»
]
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
    err = None
    if isinstance(resp, list) and resp and isinstance(resp[0], dict):
        err = resp[0].get('error')
    elif isinstance(resp, dict):
        err = resp.get('error')
    if err:
        raise SystemExit('%s: %s' % (path, err))
    return resp


def report(name):
    rows = _req('GET', 'report/%s?JSON_KV' % name)
    if not isinstance(rows, list):
        raise SystemExit('отчёт %s вернул не список: %s' % (name, str(rows)[:300]))
    return rows


def ensure_xsrf():
    global XSRF
    XSRF = _req('GET', 'xsrf?JSON').get('_xsrf', '')
    if not XSRF:
        raise SystemExit('не получен _xsrf — POST будет отвергнут')


def query_id(name):
    for r in _req('GET', 'object/22?JSON_DATA=1&LIMIT=0,1000'):
        if (r.get('r') or [''])[0] == name:
            return str(r['i'])
    raise SystemExit('нет запроса %s' % name)


def report_mode():
    qid = query_id('gp_pack')
    cols = []
    for r in _req('GET', 'object/28?JSON_DATA=1&F_U=%s&LIMIT=0,500' % qid):
        vals = (r.get('r') or []) + [''] * len(FIELDS)
        cols.append(dict(zip(FIELDS, vals[:len(FIELDS)])))
    todo = []
    print('=== #5912: колонки gp_pack (запрос %s) в %s ===' % (qid, DB))
    for src, name in GP_PACK_COLUMNS:
        have = [c for c in cols if c['100'] == name]
        if have:
            print('  %-12s есть (источник %s)' % (name, have[0]['28']))
        else:
            print('  %-12s НЕТ → создать: t28=%s t100=%s' % (name, src, name))
            todo.append((src, name))
    if not todo or not APPLY:
        print('  всё уже на месте' if not todo else '\nDRY-RUN. Записать: добавьте --apply')
        return
    ensure_xsrf()
    for src, name in todo:
        resp = post('_m_new/28?JSON&up=%s' % qid, {'up': qid, 't28': src, 't100': name})
        print('  создана колонка', name, resp.get('id') if isinstance(resp, dict) else resp)


def parse_date(s):
    s = (s or '').strip()
    if not s:
        return None
    if s.isdigit():
        return datetime.date.fromtimestamp(int(s))
    try:
        return datetime.datetime.strptime(s[:10], '%d.%m.%Y').date()
    except ValueError:
        return None


def num(s):
    try:
        return float(str(s).replace(',', '.')) if str(s).strip() != '' else 0.0
    except ValueError:
        return 0.0


def main():
    if not TOKEN:
        raise SystemExit('нужен TOKEN=<X-Authorization>')
    if REPORT_MODE:
        report_mode()
        return

    orders_rows = _req('GET', 'report/orders_list?JSON_KV&LIMIT=0,100000')
    cuts_rows = _req('GET', 'report/cut_planning?JSON_KV&LIMIT=0,100000')
    sleeve_rows = _req('GET', 'report/sleeve_tasks?JSON_KV&LIMIT=0,100000')
    gp_rows = _req('GET', 'report/gp_pack?JSON_KV&LIMIT=0,100000')
    strips = _req('GET', 'report/cut_strips?JSON_KV&LIMIT=0,100000')
    for name, rows in (('orders_list', orders_rows), ('cut_planning', cuts_rows),
                       ('sleeve_tasks', sleeve_rows), ('gp_pack', gp_rows), ('cut_strips', strips)):
        if not isinstance(rows, list):
            raise SystemExit('отчёт %s вернул не список: %s' % (name, str(rows)[:300]))
    if gp_rows and 'gp_packed' not in gp_rows[0]:
        raise SystemExit('в gp_pack нет колонок gp_fact/gp_packed — сначала --report --apply')

    orders = {}
    pos_order = {}
    for r in orders_rows:
        oid = r.get('order_id')
        o = orders.setdefault(oid, {'no': r.get('order_no'), 'status': r.get('order_status') or '',
                                    'positions': set()})
        if r.get('position_id'):
            o['positions'].add(r['position_id'])
            pos_order[r['position_id']] = oid

    cut_end = {}
    cut_end_day = {}
    order_cuts = defaultdict(set)
    pos_with_cut = set()
    for r in cuts_rows:
        cid = r.get('cut_id')
        if r.get('supply_position_id'):
            pos_with_cut.add(r['supply_position_id'])
        cut_end[cid] = bool((r.get('cut_end_date') or '').strip())
        cut_end_day[cid] = parse_date(r.get('cut_end_date'))
        oid = r.get('order_id') or pos_order.get(r.get('supply_position_id'))
        if oid:
            order_cuts[oid].add(cid)

    order_sleeves = defaultdict(list)
    for r in sleeve_rows:
        oid = pos_order.get(r.get('position_id'))
        if str(r.get('sleeve_ready') or '').strip() not in ('', '0'):
            continue                               # готовые втулки не режут (#3340)
        if oid:
            order_sleeves[oid].append((r.get('task_id'), bool((r.get('finished') or '').strip())))

    gp_by_id = {r.get('gp_id'): r for r in gp_rows}
    cut_gps = defaultdict(set)
    for r in strips:
        cut_gps[r.get('cut_id')].add(r.get('gp_id'))
    for r in gp_rows:
        cut_gps[r.get('task_id')].add(r.get('gp_id'))

    today = datetime.date.today()
    border = today - datetime.timedelta(days=MIN_AGE_DAYS)
    to_close, kept = [], defaultdict(int)
    for oid, o in sorted(orders.items(), key=lambda x: int(x[0])):
        if ONLY and oid not in ONLY:
            continue
        cuts = order_cuts.get(oid, set())
        ends = [cut_end_day.get(c) for c in cuts]
        last = max(ends) if cuts and all(ends) else None
        if REOPEN:
            if o['status'] == STATUS_DONE and last is not None and last >= border:
                to_close.append((oid, o['no'], last, len(cuts), 0, 0))
            continue
        if o['status'] in CLOSED:
            continue
        if not cuts:
            kept['нет резок'] += 1
            continue
        if not all(p in pos_with_cut for p in o['positions']):
            kept['есть позиция без резок'] += 1
            continue
        if not all(cut_end.get(c) for c in cuts):
            kept['резки не закончены'] += 1
            continue
        if last is None:
            kept['дата «Закончено» не читается'] += 1
            continue
        if last >= border:
            kept['закончен менее %d дней назад' % MIN_AGE_DAYS] += 1
            continue
        sleeves = order_sleeves.get(oid, [])
        if CHECK_SLEEVES and not all(done for _, done in sleeves):
            kept['втулки не закончены'] += 1
            continue
        gps = set()
        for c in cuts:
            for g in cut_gps.get(c, ()):
                row = gp_by_id.get(g)
                go = (row or {}).get('gp_order_id') or ''
                if go and go != oid:
                    continue                       # партия ГП другого заказа той же резки
                gps.add(g)
        unpacked = [g for g in gps if g in gp_by_id
                    and num(gp_by_id[g].get('gp_packed')) < num(gp_by_id[g].get('gp_fact'))]
        if unpacked:
            kept['упаковка не закончена'] += 1
            continue
        to_close.append((oid, o['no'], last, len(cuts), len(sleeves), len(gps)))

    if REOPEN:
        print('=== #5912: «%s» снять (последняя резка закончена после %s) в %s ===' % (STATUS_DONE, border, DB))
    else:
        print('=== #5912: заказы к закрытию в %s (последняя резка закончена раньше %s; втулки %s) ===' % (
            DB, border, 'проверяются' if CHECK_SLEEVES else 'не проверяются'))
    for oid, no, last, nc, ns, ng in to_close:
        print('  заказ %-8s № %-7s последняя резка закончена %s · резок %d, задач на втулки %d, партий ГП %d'
              % (oid, no, last.strftime('%d.%m.%Y') if last else '?', nc, ns, ng))
    print('  ИТОГО %s: %d' % ('снять статус' if REOPEN else 'к закрытию', len(to_close)))
    print('  остаются открытыми:', dict(kept))
    if not APPLY or not to_close:
        if to_close:
            print('\nDRY-RUN. Записать: добавьте --apply')
        return

    status_id = '' if REOPEN else None
    for r in _req('GET', 'object/16314?JSON_DATA=1&LIMIT=0,100'):
        if not REOPEN and (r.get('r') or [''])[0] == STATUS_DONE:
            status_id = str(r['i'])
    if status_id is None:
        raise SystemExit('в справочнике статусов заказа нет «%s»' % STATUS_DONE)
    ensure_xsrf()
    done = 0
    for oid, no, *_ in to_close:
        post('_m_set/%s?JSON' % oid, {'t%s' % REQ_ORDER_STATUS: status_id})
        done += 1
        if done % 50 == 0:
            print('  записано', done)
        time.sleep(0.05)
    print('  записано %s: %d' % ('снятий статуса' if REOPEN else 'статусов «%s»' % STATUS_DONE, done))


if __name__ == '__main__':
    main()

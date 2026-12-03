#!/usr/bin/env python3
# Чтение «Типа ножа» ролям, чьи рабочие места читают ножи (ideav/crm#5885, Фаза 2 atex).
#
# Параметры ножа (этикеток на раппорте, вал, форматы…) лежат в «Типе ножа» и подмешиваются в нож
# (label-production.js withDieTypes). Без гранта на «Тип ножа» сервер отдаёт записи типов без колонок,
# и у роли пропадают параметры ножей: пульт высечки считает рулоны партии ГП по ручьям.
#
# Что делает (повторный запуск ничего не дублирует):
#   печатает БЫЛО по ролям из docs/atex_p2_die_type_grants_5885.json (Оператор, Менеджер,
#   Руководитель — у всех есть READ на «Нож»), выдаёт READ на «Тип ножа» через _d_schema,
#   печатает СТАЛО.
#
# Запуск (только база Фазы 2):
#   TOKEN=<X-Authorization> DB=https://ideav.ru/ateh1 python3 docs/scripts/apply_die_type_grants_5885.py [--dry-run]

import os, sys, json, urllib.request, urllib.parse, urllib.error

DB = os.environ.get('DB', 'https://ideav.ru/ateh1').rstrip('/')
TOKEN = os.environ.get('TOKEN', '')
DRY = '--dry-run' in sys.argv
HERE = os.path.dirname(os.path.abspath(__file__))
GRANTS = os.path.join(HERE, '..', 'atex_p2_die_type_grants_5885.json')
LEVELS = {'52': 'BARRED', '53': 'READ', '54': 'WRITE'}
XSRF = ''


def call(method, path, fields=None):
    if fields is not None:
        fields = dict(fields, _xsrf=XSRF)
    data = urllib.parse.urlencode(fields).encode() if fields is not None else None
    r = urllib.request.Request(f'{DB}/{path}', data=data, method=method,
                               headers={'X-Authorization': TOKEN, 'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(r, timeout=60) as resp:
            body = resp.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        body = e.read().decode('utf-8', 'replace')
    try:
        return json.loads(body)
    except ValueError:
        raise SystemExit(f'{method} {path}: не JSON: {body[:300]}')


def table_id(meta, name):
    t = [x for x in meta if str(x.get('val', '')).strip().lower() == name.lower()]
    if not t:
        raise SystemExit(f'в базе нет таблицы «{name}»')
    return str(t[0]['id'])


def levels(roles, tid):
    # { имя роли: уровень гранта на таблицу tid или «нет» }
    out = {}
    rows = call('GET', 'object/42/?JSON_OBJ&LIMIT=0,1000')
    rows = rows if isinstance(rows, list) else rows.get('object', [])
    for name in roles:
        rid = next((str(x['i']) for x in rows if str(x['r'][0]).strip() == name), None)
        if not rid:
            raise SystemExit(f'нет роли «{name}»')
        g = call('GET', f'object/116/?JSON_OBJ&F_U={rid}&LIMIT=0,1000')
        g = g if isinstance(g, list) else g.get('object', [])
        hit = next((x for x in g if str(x['r'][0]).split(':')[0] == tid), None)
        out[name] = LEVELS.get(str(hit['r'][1]).split(':')[0], str(hit['r'][1])) if hit else 'нет'
    return out


def main():
    global XSRF
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    if not TOKEN:
        raise SystemExit('нет TOKEN')
    XSRF = call('GET', 'xsrf?JSON=1').get('_xsrf', '')
    meta = call('GET', 'metadata?JSON=1')
    tid = table_id(meta, 'Тип ножа')
    with open(GRANTS, encoding='utf-8') as f:
        grants = json.load(f)
    roles = [r['name'] for r in grants['roles']]
    before = levels(roles, tid)
    for name in roles:
        print(f'«{name}» → «Тип ножа» ({tid}): БЫЛО {before[name]}')
    if DRY:
        print('Сухой прогон: ничего не записано.')
        return
    res = call('POST', '_d_schema?JSON', {'json': json.dumps(grants, ensure_ascii=False)})
    if not res.get('ok'):
        print(json.dumps(res, ensure_ascii=False, indent=1))
        raise SystemExit('_d_schema отказал')
    print(f'создано {res.get("created")}, обновлено {res.get("updated")}, было {res.get("existing")}')
    after = levels(roles, tid)
    for name in roles:
        print(f'«{name}» → «Тип ножа» ({tid}): СТАЛО {after[name]}')
    if any(after[n] != 'READ' and after[n] != 'WRITE' for n in roles):
        raise SystemExit('не у всех ролей есть чтение «Типа ножа»')


if __name__ == '__main__':
    main()

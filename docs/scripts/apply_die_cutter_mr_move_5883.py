#!/usr/bin/env python3
# Пульт высечки пишет расход мастер-рулона в журнал склада (ideav/crm#5883, Фаза 2 atex) - права роли «Оператор».
#
# Что делает (повторный запуск ничего не дублирует):
#   1. проверяет «расход» в справочнике «Вид движения мастер-рулона» (без него съём с рулоном не пишется);
#   2. права роли «Оператор» из docs/atex_p2_die_cutter_mr_move_5883.json:
#      WRITE на «Движение мастер-рулона», READ на «Вид движения мастер-рулона».
#      Без READ на справочник пульт не пишет съёмы с рулоном.
#
# Запуск (только база Фазы 2):
#   TOKEN=<X-Authorization> DB=https://ideav.ru/ateh1 python3 docs/scripts/apply_die_cutter_mr_move_5883.py [--dry-run]

import os, sys, json, urllib.request, urllib.parse, urllib.error

DB = os.environ.get('DB', 'https://ideav.ru/ateh1').rstrip('/')
TOKEN = os.environ.get('TOKEN', '')
DRY = '--dry-run' in sys.argv
HERE = os.path.dirname(os.path.abspath(__file__))
GRANTS = os.path.join(HERE, '..', 'atex_p2_die_cutter_mr_move_5883.json')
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


def main():
    global XSRF
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    if not TOKEN:
        raise SystemExit('нет TOKEN')
    XSRF = call('GET', 'xsrf?JSON=1').get('_xsrf', '')
    meta = call('GET', 'metadata?JSON=1')

    t = [x for x in meta if str(x.get('val', '')).strip().lower() == 'вид движения мастер-рулона']
    if not t:
        raise SystemExit('в базе нет таблицы «Вид движения мастер-рулона»')
    objs = call('GET', f'object/{t[0]["id"]}/?JSON_KV&LIMIT=0,1000').get('object') or []
    if 'расход' not in {str(o.get('val', '')).strip().lower() for o in objs}:
        raise SystemExit('1. в «Вид движения мастер-рулона» нет «расход» - заведите значение вручную')
    print('1. «Вид движения мастер-рулона» → «расход»: есть')

    with open(GRANTS, encoding='utf-8') as f:
        grants = json.load(f)
    print('2. права: ' + '; '.join(f"{r['name']} ({len(r['grants'])})" for r in grants['roles']))
    if not DRY:
        res = call('POST', '_d_schema?JSON', {'json': json.dumps(grants, ensure_ascii=False)})
        if not res.get('ok'):
            print(json.dumps(res, ensure_ascii=False, indent=1))
            raise SystemExit('_d_schema отказал')
        print(f'   создано {res.get("created")}, обновлено {res.get("updated")}, было {res.get("existing")}')
    else:
        print('Сухой прогон: ничего не записано.')


if __name__ == '__main__':
    main()

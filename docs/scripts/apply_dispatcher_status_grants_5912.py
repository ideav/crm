#!/usr/bin/env python3
# Право диспетчера закрывать заказ (ideav/crm#5912, автозакрытие в «Планировании»).
#
# Планировщик под диспетчером пишет «Статус заказа» (16316) = «Выполнен» и фильтрует отчёты
# по подписи статуса. На ateh1 у «Диспетчера» «Заказ» = READ без гранта на статус — запись
# молча не проходит; на ateh нет READ на справочник «Статус заказа». Грант на поле (WRITE при
# READ на таблицу) сервер соблюдает — проверено записью оператора на ateh1 06.12.2026.
#
# Что делает (повторный запуск ничего не дублирует): печатает БЫЛО, выдаёт гранты из
# docs/atex_dispatcher_order_status_grants_5912.json через _d_schema, печатает СТАЛО.
#
#   TOKEN=<X-Authorization> DB=https://ideav.ru/ateh python3 -X utf8 docs/scripts/apply_dispatcher_status_grants_5912.py [--dry-run]

import os, sys, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import apply_die_type_grants_5885 as g

GRANTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'atex_dispatcher_order_status_grants_5912.json')
ROLE = 'Диспетчер'


def objects(meta):
    order = g.table_id(meta, 'Заказ')
    status_req = next(str(r['id']) for t in meta if str(t['id']) == order
                      for r in t.get('reqs', []) if str(r.get('val', '')).strip() == 'Статус заказа')
    return {'Заказ.Статус заказа': status_req, 'Статус заказа': g.table_id(meta, 'Статус заказа')}


def show(tag, objs):
    for label, oid in objs.items():
        print(f'«{ROLE}» → {label} ({oid}): {tag} {g.levels([ROLE], oid)[ROLE]}')


def main():
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    g.DB = os.environ.get('DB', 'https://ideav.ru/ateh').rstrip('/')
    g.TOKEN = os.environ.get('TOKEN', '')
    if not g.TOKEN:
        raise SystemExit('нет TOKEN')
    g.XSRF = g.call('GET', 'xsrf?JSON=1').get('_xsrf', '')
    objs = objects(g.call('GET', 'metadata?JSON=1'))
    show('БЫЛО', objs)
    if '--dry-run' in sys.argv:
        print('Сухой прогон: ничего не записано.')
        return
    with open(GRANTS, encoding='utf-8') as f:
        spec = f.read()
    res = g.call('POST', '_d_schema?JSON', {'json': spec})
    if not res.get('ok'):
        print(json.dumps(res, ensure_ascii=False, indent=1))
        raise SystemExit('_d_schema отказал')
    print(f'создано {res.get("created")}, обновлено {res.get("updated")}, было {res.get("existing")}')
    show('СТАЛО', objs)


if __name__ == '__main__':
    main()

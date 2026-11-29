#!/usr/bin/env node
// Кроссы сырья этикетки (ideav/crm#5799), только база Фазы 2 (ateh1):
//   1. «Сырьё этикетки»: недостающие марки и записи-кроссы «0043/0060» (реквизиты — как у марки-образца);
//   2. позиции этикетки: сырьё по правилу заказчика (labelMaterialCode) — марка из кросса → кросс,
//      пустое → по правилу. Сырьё вне кросса правила (выбор менеджера) не трогается.
// Запуск: TOKEN=<X-Authorization> DB=https://ideav.ru/ateh1 node docs/scripts/apply_material_cross_5799.js [--apply]
// Без --apply — сухой прогон. Журнал созданного и изменённого — material_cross_5799_log.json.
'use strict';
const fs = require('fs');
const LP = require('../../download/atex/js/label-production.js').core;

const DB = (process.env.DB || 'https://ideav.ru/ateh1').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || '';
const APPLY = process.argv.includes('--apply');
// Новая запись → марка-образец реквизитов (основа, клей, толщина, джамбо).
const RECORDS = [
    ['0062 TT/HM/YG', '0045'], ['0063 PP/HM/G', '0047'], ['0064 PP/A/G', '0052'], ['0070 PP/A/G', '0053'],
    ['0071 PP/HM/G', '0055'], ['0072 VP/HM/YG', '0056'], ['0046', '0045'], ['0057', '0052'], ['0059', '0043'], ['0073', '0047'],
    ['0043/0060', '0043'], ['0044/0061', '0044'], ['0045/0062', '0045'], ['0047/0063', '0047'], ['0052/0064', '0052'],
    ['0053/0070', '0053'], ['0055/0071', '0055'], ['0056/0072', '0056']
];
// Свой клей у марки, отличной от образца (остальные реквизиты — образца).
const GLUE = { '0046': 'морозостойкий', '0059': 'съёмный' };
const log = { created: [], positions: [] };
const save = () => { if (APPLY) fs.writeFileSync('material_cross_5799_log.json', JSON.stringify(log, null, 1)); };

// Ответ с ошибкой (HTTP или [{ error }]) останавливает накат; журнал пишется до этой записи.
async function call(path, form) {
    const r = await fetch(DB + '/' + path, { method: form ? 'POST' : 'GET', body: form ? new URLSearchParams(form) : undefined,
        headers: { 'X-Authorization': TOKEN, Accept: 'application/json' } });
    const text = await r.text();
    let j;
    try { j = JSON.parse(text); } catch (e) { throw new Error(path + ': не JSON: ' + text.slice(0, 300)); }
    const err = Array.isArray(j) ? j[0] && j[0].error : j && j.error;
    if (!r.ok || err) throw new Error(path + ': ' + (err || 'HTTP ' + r.status));
    return j;
}
// Правило до #5799 (#5552): П/Гл 0043, ЭКО 0044, ТОП 0045, Vellum 0056, П/П 0047/0055/0052/0053 по клею и «матовый».
// Сырьё, равное его ответу, проставил импорт, а не менеджер — заменяется по новому правилу.
function oldRule(nom) {
    const s = String(nom || ''), t = ((/шт\.?\s+(\S+)/i.exec(s) || [])[1] || '').toLowerCase();
    const acryl = /акрил/i.test(s), matte = /матов/i.test(s);
    const no = /^(п\/гл|пгл)/.test(t) ? 43 : t === 'эко' ? 44 : t === 'топ' ? 45 : /^vellum/.test(t) ? 56
        : (t === 'п/п' || t === 'пп') ? (acryl ? (matte ? 53 : 52) : (matte ? 55 : 47)) : 0;
    return no ? '00' + no : '';
}
const byName = (list, name) => (list || []).find((x) => String((x.field_attrs && x.field_attrs.alias) || x.val).trim() === name);

(async function main() {
    if (!TOKEN) throw new Error('нет TOKEN');
    const meta = await call('metadata?JSON');
    const mt = byName(meta, 'Сырьё этикетки'), pt = byName(meta, 'Заказанное количество');
    const posMat = String(byName(pt.reqs, 'Сырьё этикетки').id);
    const list = await call('object/' + mt.id + '/?JSON_KV&LIMIT=0,5000');
    const mats = (list.object || []).map((o) => ({ id: String(o.id), name: String(o.val), reqs: (list.reqs || {})[o.id] || {} }));
    const key = (name) => LP.materialMarks(name).join('/');
    const xsrf = APPLY ? (await call('xsrf?JSON=1'))._xsrf : '';
    for (const [name, donor] of RECORDS) {
        if (mats.some((m) => key(m.name) === key(name))) { console.log('есть:', name); continue; }
        const d = mats.find((m) => key(m.name) === donor);
        const f = { ['t' + mt.id]: name, _xsrf: xsrf };
        (mt.reqs || []).forEach((r) => {
            const v = d.reqs['ref_' + r.id] ? String(d.reqs['ref_' + r.id]).split(':').pop() : d.reqs[r.id];
            if (v != null && v !== '') f['t' + r.id] = v;
        });
        const glue = byName(mt.reqs, 'Клей');
        if (GLUE[name] && glue) f['t' + glue.id] = GLUE[name];
        console.log((APPLY ? 'создаём: ' : 'создать: ') + name + ' (как ' + d.name + (GLUE[name] ? ', клей ' + GLUE[name] : '') + ')');
        const id = APPLY ? String((await call('_m_new/' + mt.id + '?JSON&up=1', f)).obj || '') : 'new:' + name;
        if (APPLY && !/^\d+$/.test(id)) throw new Error(name + ': _m_new не вернул id');
        mats.push({ id, name, reqs: d.reqs });
        log.created.push({ id, name });
    }
    const rows = await call('report/label_positions?JSON_KV&LIMIT=0,10000');
    const stat = {};
    for (const p of rows) {
        const code = LP.labelMaterialCode(p['Номенклатура 1С']).code, cur = String(p['Сырьё'] || '');
        const target = code && mats.find((m) => key(m.name) === code);
        let why = !code ? 'правила нет' : !target ? 'нет записи ' + code : target.id === String(p['СырьёID']) ? 'уже по правилу'
            : !cur ? 'пусто → ' + code : LP.sameMaterial({ name: cur }, { name: code }) ? 'марка → ' + code
            : key(cur) === oldRule(p['Номенклатура 1С']) ? 'старое правило → ' + code : 'вне правила, не трогаем';
        stat[why] = (stat[why] || 0) + 1;
        if (!/→/.test(why)) continue;
        if (APPLY) await call('_m_set/' + p['РулоновID'] + '?JSON', { ['t' + posMat]: target.id, _xsrf: xsrf });
        log.positions.push({ id: p['РулоновID'], from: p['СырьёID'] || '', fromName: cur, to: target.id, toName: target.name });
    }
    console.log(stat);
    save();
})().catch((e) => { save(); console.error(e.message); process.exit(1); });

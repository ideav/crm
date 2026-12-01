"""Храповик тестов (crm#4515; перенос из python2node#1519/#1520, закрывает crm#5854): ослабление утверждения существующего теста без RATCHET-OK не проходит.

Только stdlib и git. Вызывается из scripts/check-test-ratchet.sh; см. комментарий там.
Ослабление = в тест-файле, который уже был в базе: удалена или изменена строка-утверждение,
ИЛИ изменённая строка лежит внутри незакрытого вызова-утверждения выше (многострочное ожидание),
ИЛИ файл удалён целиком. Переименованный файл (R<100) сравнивается со старым именем.
Новые файлы и добавленные утверждения — не ослабление.

Основание (#1520): RATCHET-OK: <что и почему> | основание: <источник> «<цитата>».
Источник: ссылка на комментарий/issue GitHub (цитату ищем в теле через API), #N (тело issue текущего
репо), `чат ДД.ММ.ГГГГ` (только формат), `тест проверял текст исходника` (без цитаты).
Env: RATCHET_BASIS_MODE=strict (по умолчанию, падает) | warn (предупреждение, не падает);
GITHUB_TOKEN, GITHUB_REPOSITORY - для API; RATCHET_FIXTURES - JSON {ключ: текст} вместо сети
(ключи: "owner/repo#N" - тело issue, "owner/repo#comment-ID" - комментарий).
"""
import json, os, re, subprocess, sys, urllib.request

# Шаблоны дословно из прежнего bash-гейта crm (#4515): TEST_RE='(\.test\.js|-test\.js|_test\.js)$|
# ^experiments/test-.*\.js$' на путях под experiments/; ASSERT_RE='assert|strictEqual|
# deepStrictEqual|notEqual|\bok\(|throws|expect'.
TEST_RE = re.compile(r'^experiments/(.*(\.test\.js|-test\.js|_test\.js)|test-.*\.js)$')
ASSERT_RE = re.compile(r'assert|strictEqual|deepStrictEqual|notEqual|\bok\(|throws|expect')
OK_RE = re.compile(r'^[ \t]*RATCHET-OK:[ \t]*(\S.*)$', re.M)
BS = chr(92)
STR_RE = re.compile('|'.join(q + '(?:' + BS * 2 + '.|[^' + q + BS * 2 + '])*' + q for q in ('"', "'", chr(96))))
BASIS_SPLIT = '| основание:'
FORMAT_HELP = ('нужен формат: RATCHET-OK: <что и почему> | основание: <источник> «<дословная цитата>»; '
               'источник: https://github.com/<owner>/<repo>/issues/N#issuecomment-ID, #N, '
               'чат ДД.ММ.ГГГГ, либо «тест проверял текст исходника» (без цитаты)')
URL_RE = re.compile(r'^https://github\.com/([\w.-]+/[\w.-]+)/issues/(\d+)(?:#issuecomment-(\d+))?$')
CHAT_RE = re.compile(r'^чат\s+\d{2}\.\d{2}\.\d{4}$', re.I)
SRC_TEXT = 'тест проверял текст исходника'
QUOTE_RE = re.compile('«(.+)»', re.S)
HUNK_RE = re.compile(r'^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@')


def git(*a):
    r = subprocess.run(('git', '-c', 'core.quotepath=false') + a, capture_output=True)
    return r.stdout.decode('utf-8', 'replace')


def norm(t):
    t = t.lower().replace('ё', 'е')
    t = re.sub('[«»"' + chr(39) + '„“”]', '', t)
    return ' '.join(t.split())


def fetch(repo, num, comment):
    """Тело комментария/issue: фикстура RATCHET_FIXTURES или GitHub API. None - не удалось."""
    key = '%s#comment-%s' % (repo, comment) if comment else '%s#%s' % (repo, num)
    fx = os.environ.get('RATCHET_FIXTURES')
    if fx:
        try:
            return json.load(open(fx, encoding='utf-8')).get(key)
        except (OSError, ValueError):
            return None
    path = 'issues/comments/' + comment if comment else 'issues/' + num
    req = urllib.request.Request('https://api.github.com/repos/%s/%s' % (repo, path),
                                 headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'ratchet'})
    tok = os.environ.get('GITHUB_TOKEN')
    if tok:
        req.add_header('Authorization', 'Bearer ' + tok)
    for _ in range(3):
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.load(r).get('body') or ''
        except Exception:
            pass
    return None


def check_basis(reason):
    """Разбор одной строки RATCHET-OK -> {'ok', 'source', 'quote', 'status'}."""
    res = {'ok': False, 'source': '', 'quote': '', 'status': '', 'reason': reason.strip()}
    if BASIS_SPLIT not in reason:
        res['status'] = 'нет «| основание:» - ' + FORMAT_HELP
        return res
    _, b = reason.rsplit(BASIS_SPLIT, 1)
    b = b.strip()
    m = QUOTE_RE.search(b)
    src = (b[:m.start()] if m else b).strip()
    quote = m.group(1).strip() if m else ''
    res['source'], res['quote'] = src, quote
    if src.lower() == SRC_TEXT:
        res['ok'], res['status'] = True, 'принято (тест проверял текст исходника)'
        return res
    if not quote:
        res['status'] = 'нет цитаты - ' + FORMAT_HELP
        return res
    u, n = URL_RE.match(src), re.match(r'^#(\d+)$', src)
    if CHAT_RE.match(src):
        res['ok'], res['status'] = True, 'чат: проверен только формат, цитата видна в комментарии'
        return res
    if not (u or n):
        res['status'] = 'неизвестный источник «%s» - %s' % (src, FORMAT_HELP)
        return res
    if u:
        repo, num, cid = u.group(1), u.group(2), u.group(3)
    else:
        repo, num, cid = os.environ.get('GITHUB_REPOSITORY', ''), n.group(1), None
        if not repo:
            res['status'] = 'не задан GITHUB_REPOSITORY для %s' % src
            return res
    body = fetch(repo, num, cid)
    if body is None:
        res['status'] = 'источник %s не загружен' % src
    elif norm(quote) in norm(body):
        res['ok'], res['status'] = True, 'цитата найдена в источнике'
    else:
        res['status'] = 'цитата не найдена в источнике %s: «%s»' % (src, quote)
    return res


def depth(line):
    s = STR_RE.sub('""', line)
    return sum(s.count(c) for c in '([{') - sum(s.count(c) for c in ')]}')


def in_multiline_assert(old_lines, lineno, back=40):
    """Строка lineno (1-based, старый файл) внутри незакрытого вызова-утверждения выше."""
    idx = lineno - 1
    for j in range(idx - 1, max(-1, idx - back), -1):
        if j < len(old_lines) and ASSERT_RE.search(old_lines[j]) and depth(old_lines[j]) > 0:
            if sum(depth(x) for x in old_lines[j:idx]) > 0:
                return True
    return False


def short(s, n=70):
    s = ' '.join(s.split())
    return s if len(s) <= n else s[:n - 1] + '…'


def hunks(patch):
    """[(old_start, [removed], [added])] из -U0 диффа одного файла."""
    res, cur = [], None
    for ln in patch.split('\n'):
        m = HUNK_RE.match(ln)
        if m:
            cur = (int(m.group(1)), [], [])
            res.append(cur)
        elif cur is not None and ln[:1] == '-' and not ln.startswith('---'):
            cur[1].append(ln[1:])
        elif cur is not None and ln[:1] == '+' and not ln.startswith('+++'):
            cur[2].append(ln[1:])
    return res


def file_weak(mb, head, old, new):
    """Ослабление в одном файле (при переименовании old != new) или None."""
    hs = hunks(git('diff', '-U0', '-M', mb, head, '--', old, new))
    added = {}
    for _, _, ad in hs:
        for a in ad:
            added[a.strip()] = added.get(a.strip(), 0) + 1
    old_lines = None
    lost, ml, first = 0, 0, None
    for start, rem, ad in hs:
        for k, r in enumerate(rem):
            hit = False
            if ASSERT_RE.search(r):
                if added.get(r.strip(), 0) > 0:  # то же утверждение перенесено — не потеря
                    added[r.strip()] -= 1
                    continue
                lost += 1
                hit = True
            else:
                if old_lines is None:
                    old_lines = git('show', mb + ':' + old).split('\n')
                if in_multiline_assert(old_lines, start + k):
                    ml += 1
                    hit = True
            if hit and first is None:
                first = (r, ad[min(k, len(ad) - 1)] if ad else '')
    if not (lost or ml):
        return None
    return {'file': new, 'kind': 'утверждение' if lost else 'многострочное', 'lost': lost + ml,
            'was': short(first[0]), 'now': short(first[1]) or '(удалено)'}


def analyze(mb, head):
    out = []
    for ln in git('diff', '--name-status', '-M', mb, head).split('\n'):
        p = ln.split('\t')
        if len(p) < 2:
            continue
        st, old, new = p[0], p[1], p[-1]
        if not TEST_RE.search(old):
            continue
        if st == 'D':
            n = sum(1 for x in git('show', mb + ':' + old).split('\n') if ASSERT_RE.search(x))
            out.append({'file': old, 'kind': 'удалён', 'lost': n, 'was': '(файл удалён целиком)', 'now': ''})
        elif st == 'M' or (st[0] == 'R' and st != 'R100'):
            w = file_weak(mb, head, old, new)
            if w:
                out.append(w)
    return out


def render(weak, checks):
    lines = ['### Храповик: ослаблены ожидания существующих тестов', '',
             '| файл | вид | потеряно | было → стало |', '|---|---|---|---|']
    for w in weak:
        was = w['was'].replace('|', BS + '|')
        now = (w['now'] or '—').replace('|', BS + '|')
        lines.append('| `%s` | %s | %d | `%s` → `%s` |' % (w['file'], w['kind'], w['lost'], was, now))
    lines.append('')
    if checks:
        lines += ['**Основание ослабления**', '']
        for c in checks:
            lines.append('- %s: %s' % ('OK' if c['ok'] else 'НЕ ЗАСЧИТАНО', c['reason']))
            if c['source']:
                lines.append('  - источник: %s; цитата: %s' % (c['source'], '«%s»' % c['quote'] if c['quote'] else '—'))
            lines.append('  - проверка основания: ' + c['status'])
    else:
        lines.append('Ожидание верное - чини код. Устарело - строка `RATCHET-OK: <причина и чьё решение>` '
                     'в теле PR или в сообщении коммита.')
    return '\n'.join(lines)


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    base_ref = sys.argv[1] if len(sys.argv) > 1 else 'origin/main'
    head = sys.argv[2] if len(sys.argv) > 2 else 'HEAD'
    mb = git('merge-base', base_ref, head).strip()
    if not mb:
        print('храповик: нет базы %s - проверка пропущена' % base_ref)
        return 0
    weak = analyze(mb, head)
    msgs = git('log', '--format=%B', mb + '..' + head)
    reasons = OK_RE.findall(os.environ.get('RATCHET_DECLARATION', '') + '\n' + msgs)
    report = os.environ.get('RATCHET_REPORT')
    if not weak:
        print('храповик: ослаблений нет')
        if report:
            open(report, 'w', encoding='utf-8').write('')
        return 0
    checks = [check_basis(r) for r in reasons]
    text = render(weak, checks)
    print(text)
    if report:
        open(report, 'w', encoding='utf-8').write(text + chr(10))
    if any(c['ok'] for c in checks):
        print(chr(10) + 'храповик: ослабление ЗАЯВЛЕНО с основанием (RATCHET-OK) - пропускаю')
        return 0
    if checks:
        for c in checks:
            print('храповик: основание не засчитано: ' + c['status'])
        if os.environ.get('RATCHET_BASIS_MODE', 'strict') == 'warn':
            print('храповик: ПРЕДУПРЕЖДЕНИЕ (RATCHET_BASIS_MODE=warn) - не падаю')
            return 0
    return 1


if __name__ == '__main__':
    sys.exit(main())

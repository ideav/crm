"""Собирает PDF для заказчика из docs/atex_phase2_user_guide.md (crm#5887).

    python docs/scripts/build_atex_phase2_guide_pdf.py [выходной.pdf]

Нужны: pip install markdown; Chrome или Edge (печать в PDF headless).
Внутренние ссылки и упоминания стенда заменяются в копии текста, сам md не меняется.
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import markdown

DOCS = Path(__file__).resolve().parent.parent
SRC = DOCS / "atex_phase2_user_guide.md"
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else DOCS / "atex_phase2_user_guide.pdf"
DATE = "декабрь 2026"

# Правки только для версии заказчику: без адреса стенда и ссылок на файлы репозитория.
CUSTOMER_EDITS = [
    (r"Скриншоты сняты на стенде `ideav\.ru/ateh1` 02\.12\.2026, экраны задач на втулки — 03\.12\.2026 "
     r"\(часть экранов импорта — от 23\.11, они не менялись\)\.",
     "Скриншоты сняты на тестовой базе 02–03.12.2026."),
    (r" Как склад МР влияет на план — \[мастер-рулоны и планирование\]\([^)]*\)\.", ""),
    (r"на стенде TC-20", "TC-20"),
    (r"Порядок проверки на стенде после", "Порядок проверки после"),
]

CSS = """
@page { size: A4; margin: 16mm 15mm 16mm 15mm; }
body { font-family: "Segoe UI", Arial, sans-serif; font-size: 10.5pt; line-height: 1.45; color: #1a1a1a; }
.cover { height: 250mm; display: flex; flex-direction: column; justify-content: center; page-break-after: always; }
.cover .kicker { color: #2b5797; font-size: 13pt; letter-spacing: .04em; text-transform: uppercase; }
.cover h1 { font-size: 30pt; margin: 8mm 0 6mm; border: 0; }
.cover .sub { font-size: 13pt; color: #444; max-width: 140mm; }
.cover .date { margin-top: 20mm; color: #666; }
h1 { font-size: 20pt; }
h2 { font-size: 15pt; color: #2b5797; border-bottom: 1.5px solid #2b5797; padding-bottom: 2px;
     margin-top: 9mm; page-break-after: avoid; }
h2.newpage { page-break-before: always; margin-top: 0; }
h3 { font-size: 12pt; page-break-after: avoid; }
table { border-collapse: collapse; width: 100%; margin: 3mm 0 4mm; font-size: 9.5pt; page-break-inside: auto; }
tr { page-break-inside: avoid; }
th, td { border: 1px solid #b8c4d6; padding: 3px 6px; vertical-align: top; text-align: left; }
th { background: #e8eef7; }
code { font-family: Consolas, monospace; font-size: 9pt; background: #f2f2f2; padding: 0 2px; }
figure { margin: 4mm 0 5mm; page-break-inside: avoid; text-align: center; }
figure img { max-width: 100%; max-height: 108mm; border: 1px solid #ccc; }
figcaption { font-size: 9pt; color: #555; margin-top: 1.5mm; }
.toc ol { padding-left: 6mm; } .toc li { margin: 1mm 0; }
"""


def build_html() -> str:
    text = SRC.read_text(encoding="utf-8")
    for pat, repl in CUSTOMER_EDITS:
        text, n = re.subn(pat, repl, text)
        if n == 0:
            raise SystemExit(f"правка не применилась (md изменился?): {pat[:60]}")
    title_line, body = text.split("\n", 1)
    title = title_line.lstrip("# ").strip()
    html = markdown.markdown(body, extensions=["tables", "sane_lists"])
    # Картинка с подписью из alt: <p><img alt="X" src="Y" /></p> → figure.
    img_dir = (DOCS / "atex_phase2_guide").as_uri()
    html = re.sub(
        r'<p><img alt="([^"]*)" src="atex_phase2_guide/([^"]+)" /></p>',
        lambda m: f'<figure><img src="{img_dir}/{m.group(2)}" alt="{m.group(1)}">'
                  f'<figcaption>{m.group(1)}</figcaption></figure>', html)
    # Каждый шаг — с новой страницы.
    html = re.sub(r"<h2>(Шаг 1\.|Шаг 2\.|Шаг 3\.|Шаг 4\.|Шаг 5\.|Шаг 5а\.|Шаг 6\.|Что изменилось)",
                  r'<h2 class="newpage">\1', html)
    heads = re.findall(r"<h2[^>]*>(.*?)</h2>", html)
    toc = "".join(f"<li>{h}</li>" for h in heads)
    head, sub = title.split(":", 1) if ":" in title else (title, "")
    cover = (f'<section class="cover"><div class="kicker">АТЕХ · {head}</div>'
             f'<h1>{sub.strip().capitalize() or head}</h1>'
             f'<div class="sub">Порядок работы от выгрузки заказов из 1С до задания на пульте высечки, '
             f'пульта втулкореза и упаковки.</div>'
             f'<div class="toc"><ol>{toc}</ol></div>'
             f'<div class="date">{DATE}</div></section>')
    return (f'<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>{title}</title>'
            f"<style>{CSS}</style></head><body>{cover}{html}</body></html>")


def find_browser() -> str:
    for p in (os.environ.get("CHROME"),
              r"C:\Program Files\Google\Chrome\Application\chrome.exe",
              r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
              shutil.which("chromium"), shutil.which("google-chrome"), shutil.which("chrome")):
        if p and Path(p).exists():
            return p
    raise SystemExit("не найден Chrome/Edge (задайте CHROME=путь)")


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        page = Path(tmp) / "guide.html"
        page.write_text(build_html(), encoding="utf-8")
        subprocess.run([find_browser(), "--headless=new", "--disable-gpu", "--no-pdf-header-footer",
                        f"--user-data-dir={tmp}/prof", "--allow-file-access-from-files",
                        f"--print-to-pdf={OUT}", page.as_uri()], check=True, timeout=180)
    print(f"{OUT} ({OUT.stat().st_size // 1024} КБ)")


if __name__ == "__main__":
    main()

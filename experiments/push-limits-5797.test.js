// #5797 — НАСТРОЙКА «НЕ СЛАТЬ ПУШИ» И ОГРАНИЧЕНИЕ ЧАСТОТЫ ПУШЕЙ: POST /{db}/_push_token mute=1|0|get
// (include/push_tokens.php, `_push_prefs`), Push_quota в include/push.php — PUSH_BURST за запрос со
// сводкой «Ещё уведомлений: K», PUSH_RATE_PER_MIN за минуту, PUSH_MAX_PER_FLUSH POST за запрос.
// Проверяет PHP-код — на PHP.
// Этот файл — обёртка, которая заводит php-тест в общий гейт (`bash scripts/run-tests.sh`).
//
// rules: none (defect #5797)
//
// Run with: node experiments/push-limits-5797.test.js

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'push-limits-5797.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR тест выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, проверки пределов пушей не выполнены: ' + phpTest);
    console.log('       прогон вручную: php experiments/push-limits-5797.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — push-limits-5797.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — push-limits-5797.test.php');
}

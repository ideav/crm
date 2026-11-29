// #5797 — ПУШИ МОБИЛЬНОГО ПРИЛОЖЕНИЯ (gram-mobile) ПО СОБЫТИЯМ УВЕДОМЛЕНИЙ, серверная
// (PHP) сторона: Ws_notify отдаёт уведомление в Push_notify (include/push.php), после ответа
// Push_flush читает токены из реестра `_push_tokens` и шлёт FCM HTTP v1 на каждое устройство;
// UNREGISTERED — токен удаляется. Проверяет include/push.php и хук в include/ws_push.php —
// на PHP, потому что проверяемый код на PHP.
// Этот файл — обёртка, которая заводит php-тест в общий гейт (`bash scripts/run-tests.sh`).
//
// rules: none (defect #5797)
//
// Run with: node experiments/mobile-push-5797.test.js

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'mobile-push-5797.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR тест выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, проверки пушей не выполнены: ' + phpTest);
    console.log('       прогон вручную: php experiments/mobile-push-5797.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — mobile-push-5797.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — mobile-push-5797.test.php');
}

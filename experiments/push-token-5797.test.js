// #5797 — регистрация токена пушей мобильного приложения (POST /{db}/_push_token):
// Push_token_request из include/push_tokens.php — коды ответов, перенос токена,
// отзыв своей регистрации, предел устройств. Проверяемый код на PHP, поэтому тест на PHP.
// Этот файл — обёртка, которая заводит php-тест в общий гейт (`bash scripts/run-tests.sh`).
//
// Run with: node experiments/push-token-5797.test.js

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'push-token-5797.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR тест выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, проверки токенов пушей не выполнены: ' + phpTest);
    console.log('       прогон вручную: php experiments/push-token-5797.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — push-token-5797.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — push-token-5797.test.php');
}

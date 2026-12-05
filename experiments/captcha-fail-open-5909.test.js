// Обёртка гейта для experiments/captcha-fail-open-5909.test.php.
// Сам предмет на PHP — проверка капчи живёт в index.php (#5909).

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'captcha-fail-open-5909.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR мерка выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, fail-open капчи (#5909) не проверен: ' + phpTest);
    console.log('       прогон вручную: php experiments/captcha-fail-open-5909.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — captcha-fail-open-5909.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — captcha-fail-open-5909.test.php');
}

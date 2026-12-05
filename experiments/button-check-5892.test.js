// Обёртка гейта для experiments/button-check-5892.test.php (crm#5892: проверка перед записью).
// Сам предмет на PHP — проверку ведут index.php и include/button_triggers.php.

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'button-check-5892.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR мерка выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, проверка перед записью не проверена: ' + phpTest);
    console.log('       прогон вручную: php experiments/button-check-5892.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — button-check-5892.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — button-check-5892.test.php');
}

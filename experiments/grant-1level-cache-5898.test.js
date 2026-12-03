// Обёртка гейта для experiments/grant-1level-cache-5898.test.php (#5898).
// Сам предмет на PHP — Grant_1level в index.php: кэш вывода «таблица видна по ссылке».

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'grant-1level-cache-5898.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR мерка выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, кэш Grant_1level не проверен: ' + phpTest);
    console.log('       прогон вручную: php experiments/grant-1level-cache-5898.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — grant-1level-cache-5898.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — grant-1level-cache-5898.test.php');
}

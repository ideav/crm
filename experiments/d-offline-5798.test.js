// Обёртка гейта для experiments/d-offline-5798.test.php (gram-mobile#5798).
// Предмет на PHP — флаг offline-годности таблицы (D_toggle_offline в index.php).

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'd-offline-5798.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Громкий SKIP только при отсутствии php: на ubuntu-latest (CI) php есть,
    // и мерка в гейте выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, offline-флаг таблицы не проверен: ' + phpTest);
    console.log('       прогон вручную: php experiments/d-offline-5798.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) process.exitCode = 1;

// Обёртка гейта для experiments/guest-forbidden-5873.test.php (ideav/crm#5873).
// Предмет на PHP — запрет гостю опасных действий (Guest_forbidden_action, index.php).

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'guest-forbidden-5873.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR мерка выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, запрет гостю не проверен: ' + phpTest);
    console.log('       прогон вручную: php experiments/guest-forbidden-5873.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — guest-forbidden-5873.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — guest-forbidden-5873.test.php');
}

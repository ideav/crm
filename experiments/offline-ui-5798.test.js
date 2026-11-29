// #5798 — ПЕРЕКЛЮЧАТЕЛЬ OFFLINE В РЕДАКТОРЕ СТРУКТУРЫ: кейс &edit_typs отдаёт attrs таблицы
// (self-descriptor, флаг offline #5815), edit_types.html читает его в t[].x, чекбокс переключает
// _d_offline. Проверяется php-код ядра и рендер шаблона — потому что проверяемый код на PHP.
// Этот файл — обёртка, которая заводит php-тест в общий гейт (`bash scripts/run-tests.sh`).
//
// Run with: node experiments/offline-ui-5798.test.js

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'offline-ui-5798.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR тест выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, проверки переключателя offline не выполнены: ' + phpTest);
    console.log('       прогон вручную: php experiments/offline-ui-5798.test.php');
    return;
}

const run = spawnSync('php', ['-d', 'extension=mysqli', phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — offline-ui-5798.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — offline-ui-5798.test.php');
}

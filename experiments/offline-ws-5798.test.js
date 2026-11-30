// crm#5798 — OFFLINE-ФЛАГ РАБОЧЕГО МЕСТА: команда _d_offline_ws и хелпер Menu_offline_marked
// (маркер offline=1 в параметрах пункта меню, t=158). Проверяется php-код ядра — потому что
// проверяемый код на PHP. Этот файл — обёртка, которая заводит php-тест в общий гейт
// (`bash scripts/run-tests.sh`).
//
// Run with: node experiments/offline-ws-5798.test.js

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'offline-ws-5798.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR тест выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, offline-флаг рабочего места не проверен: ' + phpTest);
    console.log('       прогон вручную: php experiments/offline-ws-5798.test.php');
    return;
}

const run = spawnSync('php', ['-d', 'extension=mysqli', phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — offline-ws-5798.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — offline-ws-5798.test.php');
}

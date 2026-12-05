// #5889 — подготовка SET запроса: Report_set_value / Report_set_target / Report_set_ref из
// include/report_set.php (значение из формулы, цель записи, разрешение ссылок).
// Проверяемый код на PHP, поэтому тест на PHP.
// Этот файл — обёртка, которая заводит php-тест в общий гейт (`bash scripts/run-tests.sh`).
//
// Run with: node experiments/report-set-prepare-5889.test.js

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'report-set-prepare-5889.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR тест выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, проверки подготовки SET не выполнены: ' + phpTest);
    console.log('       прогон вручную: php experiments/report-set-prepare-5889.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — report-set-prepare-5889.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — report-set-prepare-5889.test.php');
}

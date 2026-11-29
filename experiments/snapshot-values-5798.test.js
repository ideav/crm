// #5798 — OFFLINE-СНАПШОТ: значения колонок записей, маски строк одним проходом по таблице,
// меню своей роли (FR_RoleID — только администратору базы).
// Проверяется функция Snapshot_build ядра на PHP — потому что проверяемый код на PHP.
// Этот файл — обёртка, которая заводит php-тест в общий гейт (`bash scripts/run-tests.sh`).
//
// Run with: node experiments/snapshot-values-5798.test.js

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'snapshot-values-5798.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR тест выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, проверки значений offline-снапшота не выполнены: ' + phpTest);
    console.log('       прогон вручную: php experiments/snapshot-values-5798.test.php');
    return;
}

const run = spawnSync('php', ['-d', 'extension=mysqli', phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — snapshot-values-5798.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — snapshot-values-5798.test.php');
}

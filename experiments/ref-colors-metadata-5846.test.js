// Обёртка гейта для experiments/ref-colors-metadata-5846.test.php (цветные метки в metadata).
// Предмет на PHP — сборка "colors" в case "metadata" (index.php).

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'ref-colors-metadata-5846.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    // Пропуск ГРОМКИЙ и только при отсутствии php: на ubuntu-latest (CI) php есть,
    // так что в гейте PR мерка выполняется по-настоящему.
    console.log('SKIP — php не найден в PATH, colors metadata не проверен: ' + phpTest);
    console.log('       прогон вручную: php experiments/ref-colors-metadata-5846.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL — ref-colors-metadata-5846.test.php упал (код ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS — ref-colors-metadata-5846.test.php');
}

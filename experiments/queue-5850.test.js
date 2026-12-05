// Обёртка гейта для experiments/queue-5850.test.php.
// Сам предмет на PHP — очередь отправок include/queue.php и воркер (#5850).

const { spawnSync } = require('child_process');
const path = require('path');

const phpTest = path.join(__dirname, 'queue-5850.test.php');

const probe = spawnSync('php', ['-v'], { encoding: 'utf8' });
if (probe.error) {
    console.log('SKIP - php not found in PATH, queue (#5850) not checked: ' + phpTest);
    console.log('       manual run: php experiments/queue-5850.test.php');
    return;
}

const run = spawnSync('php', [phpTest], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
    console.log('FAIL - queue-5850.test.php failed (code ' + run.status + ')');
    process.exitCode = 1;
} else {
    console.log('PASS - queue-5850.test.php');
}

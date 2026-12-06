<?php
# include/connection.php ядра integram.io для стенда характеризации SET (issue #5889).
# В репозитории у этого ядра лежит шаблон с заглушками (integram.io/include/connection.php);
# stand.sh кладёт этот файл на его место внутри контейнера. Параметры — из окружения контейнера.
$connection = mysqli_connect(getenv("INTEGRAM_DB_HOST"), getenv("INTEGRAM_DB_USER"), getenv("INTEGRAM_DB_PASSWORD"), getenv("INTEGRAM_DB_NAME")) or die("Couldn't connect.");
$connection->set_charset("utf8mb4");

if(!mysqli_query($connection, "SELECT 1 FROM $z LIMIT 1") && ($z !== "auth.asp")){
    header("HTTP/1.0 404 Not found");
    die("$z does not exist");
}

global $mail_config;
$mail_config['smtp_username'] = 'stand@example.invalid';
$mail_config['smtp_port'] = '25';
$mail_config['smtp_host'] = '127.0.0.1';
$mail_config['smtp_password'] = '';
$mail_config['smtp_debug'] = false;
$mail_config['smtp_charset'] = 'utf-8';
$mail_config['smtp_from'] = 'Integram';
define("ADMINEMAIL", "stand@example.invalid");
define("TEMPLATES", ":en:ru:fu:");
define("ADMINHASH", sha1($_SERVER["SERVER_NAME"].$z.getenv("INTEGRAM_MASTER_PASSWORD")));
define("SALT", getenv("INTEGRAM_SALT"));
define("SMS_SADR", "stand");
define("SMS_OP", "http://127.0.0.1/");
define("G_CLIENT_ID", "stand");
define("G_CLIENT_PK", "stand");
define("Y_CLIENT_ID", "stand");
define("Y_CLIENT_PK", "stand");

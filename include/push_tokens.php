<?php
# crm#5797: токены пушей мобильного приложения (gram-mobile). Страница базы в WebView
# регистрирует токен устройства своей сессией: POST /{db}/_push_token, form: _xsrf, token,
# platform (android|ios), revoke=1 — отзыв. Ответ {"ok":true} — успех, иначе 400/403/405/500 JSON.
#
# Реестр — таблица `_push_tokens` в схеме приложения: имя базы начинается с буквы, поэтому с
# таблицей базы не совпадает, а права нужны те же, что на таблицы баз. Одна строка на пару
# (токен, база): устройство получает пуши из каждой базы, где с него регистрировались. В одной
# базе повторная регистрация того же токена переносит его на последнего вошедшего.
# Запросы — через mysqli_query, не Exec_sql: токен не должен попасть в журнал <db>_sql.jsonl.
#
# Настройка «не слать пуши» — mute=1 (отключить), mute=0 (включить), mute=get (узнать); токен
# для неё не нужен. Ответ {"ok":true,"mute":bool}. Хранится в `_push_prefs` на пару (база, логин)
# и не зависит от устройств: новый токен настройку не сбрасывает. Там же — счётчик частоты
# отправки (include/push.php, Push_quota).
define("PUSH_REGISTRY", "`_push_tokens`");
if(!defined("PUSH_PREFS"))
	define("PUSH_PREFS", "`_push_prefs`");
define("PUSH_TOKENS_PER_USER", 10);	# устройств на пользователя в базе; лишние — самые старые
function Push_q($conn, $sql){
	$res = mysqli_query($conn, $sql);
	if($res === FALSE)
		throw new \Exception(mysqli_error($conn));
	return $res;
}
function Push_esc($conn, $s){
	return "'".mysqli_real_escape_string($conn, (string)$s)."'";
}
function Push_registry($conn){
	Push_q($conn, "CREATE TABLE IF NOT EXISTS ".PUSH_REGISTRY." (token VARCHAR(1024) CHARACTER SET ascii COLLATE ascii_bin NOT NULL"
		.", db VARCHAR(64) NOT NULL, user_id BIGINT NOT NULL, login VARCHAR(255) NOT NULL DEFAULT ''"
		.", platform VARCHAR(8) NOT NULL, created TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP"
		.", UNIQUE KEY token_db (token, db), KEY (db, user_id), KEY (db, login)) DEFAULT CHARSET=utf8mb4");
	# Таблица прежнего вида — UNIQUE (token): ключ переводится на (token, db)
	if(mysqli_fetch_assoc(Push_q($conn, "SHOW INDEX FROM ".PUSH_REGISTRY." WHERE Key_name='token'")))
		Push_q($conn, "ALTER TABLE ".PUSH_REGISTRY." DROP INDEX token, ADD UNIQUE KEY token_db (token, db)");
	Push_prefs_registry($conn);	# настройки и счётчики пушей (include/push.php читает их в shutdown, где DDL нельзя)
}
function Push_prefs_registry($conn){
	Push_q($conn, "CREATE TABLE IF NOT EXISTS ".PUSH_PREFS." (db VARCHAR(64) NOT NULL, login VARCHAR(255) NOT NULL"
		.", muted TINYINT NOT NULL DEFAULT 0, win INT UNSIGNED NOT NULL DEFAULT 0, cnt INT UNSIGNED NOT NULL DEFAULT 0"
		.", PRIMARY KEY (db, login)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin");	# логин уже в нижнем регистре; без _bin josé = jose
}
# Пуши пользователю в базе: $muted TRUE/FALSE — записать, NULL — только прочитать. Возвращает, отключены ли.
function Push_mute($conn, $db, $login, $muted){
	Push_prefs_registry($conn);
	$d = Push_esc($conn, $db);
	$l = Push_esc($conn, mb_strtolower((string)$login, "UTF-8"));
	if($muted !== NULL)
		Push_q($conn, "INSERT INTO ".PUSH_PREFS." (db, login, muted) VALUES ($d, $l, ".($muted ? 1 : 0).") ON DUPLICATE KEY UPDATE muted=VALUES(muted)");
	$row = mysqli_fetch_assoc(Push_q($conn, "SELECT muted FROM ".PUSH_PREFS." WHERE db=$d AND login=$l"));
	return is_array($row) && (int)$row["muted"] === 1;
}
# Токен FCM/APNs: печатные символы без пробелов и кавычек, 20–1024 знака
function Push_token_valid($token){
	return is_string($token) && preg_match('/^[A-Za-z0-9_:.\-]{20,1024}$/', $token) === 1;
}
# $user — array("id" => …, "login" => …) вошедшего; $req — параметры запроса (уже после check()).
# Возвращает array("code" => HTTP-код, "body" => ответ); ошибка MySQL — 500 JSON.
function Push_token_request($conn, $db, $user, $method, $req){
	try{
		return Push_token_handle($conn, $db, $user, $method, $req);
	}
	catch(\Exception $e){
		return array("code" => 500, "body" => array("error" => t9n("[RU]Реестр токенов недоступен[EN]Token registry is unavailable")));
	}
}
function Push_token_handle($conn, $db, $user, $method, $req){
	if($method !== "POST")
		return array("code" => 405, "body" => array("error" => t9n("[RU]Только POST[EN]POST only")));
	$login = isset($user["login"]) ? (string)$user["login"] : "";
	$uid = isset($user["id"]) ? (int)$user["id"] : 0;
	if($login === "" || $login === "guest" || $uid <= 0)
		return array("code" => 403, "body" => array("error" => t9n("[RU]Нужен вход в базу[EN]Login required")));
	if(isset($req["mute"])){
		$mute = is_string($req["mute"]) ? $req["mute"] : "";
		if(!in_array($mute, array("0", "1", "get"), TRUE))
			return array("code" => 400, "body" => array("error" => t9n("[RU]mute — 1, 0 или get[EN]mute must be 1, 0 or get")));
		$muted = Push_mute($conn, $db, $login, $mute === "get" ? NULL : $mute === "1");
		return array("code" => 200, "body" => array("ok" => TRUE, "mute" => $muted));
	}
	$token = isset($req["token"]) ? $req["token"] : "";
	if(!Push_token_valid($token))
		return array("code" => 400, "body" => array("error" => t9n("[RU]Неверный token[EN]Invalid token")));
	$revoke = isset($req["revoke"]) && (string)$req["revoke"] === "1";
	$platform = isset($req["platform"]) && is_string($req["platform"]) ? $req["platform"] : "";
	if(!$revoke && !in_array($platform, array("android", "ios"), TRUE))
		return array("code" => 400, "body" => array("error" => t9n("[RU]platform — android или ios[EN]platform must be android or ios")));
	Push_registry($conn);
	$t = Push_esc($conn, $token);
	$d = Push_esc($conn, $db);
	if($revoke){	# отзывается только своя регистрация в этой базе; чужой токен не трогается
		Push_q($conn, "DELETE FROM ".PUSH_REGISTRY." WHERE token=$t AND db=$d AND user_id=$uid");
		return array("code" => 200, "body" => array("ok" => TRUE));
	}
	Push_q($conn, "INSERT INTO ".PUSH_REGISTRY." (token, db, user_id, login, platform) VALUES ($t, $d, $uid, "
		.Push_esc($conn, $login).", ".Push_esc($conn, $platform).") ON DUPLICATE KEY UPDATE"
		." user_id=VALUES(user_id), login=VALUES(login), platform=VALUES(platform), created=CURRENT_TIMESTAMP");
	# Сверх PUSH_TOKENS_PER_USER устройств — удаляются самые старые регистрации; только что
	# записанный токен — первым (у created точность в секунду)
	$res = Push_q($conn, "SELECT token FROM ".PUSH_REGISTRY." WHERE db=$d AND user_id=$uid"
		." ORDER BY token=$t DESC, created DESC, token LIMIT ".PUSH_TOKENS_PER_USER.", 1000");
	$old = array();
	while($row = mysqli_fetch_assoc($res))
		$old[] = Push_esc($conn, $row["token"]);
	if(count($old))
		Push_q($conn, "DELETE FROM ".PUSH_REGISTRY." WHERE db=$d AND user_id=$uid AND token IN (".implode(",", $old).")");
	return array("code" => 200, "body" => array("ok" => TRUE));
}

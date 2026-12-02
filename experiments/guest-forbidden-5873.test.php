<?php
# Мерка к issue #5873: анонимному посетителю (пользователь guest, вход без логина) запрещены
# _m_fetchurl, /ai/chat, _m_action, _mail, _mcp_token, _mcp_revoke; вошедшему — разрешены,
# прочие действия гостю не закрываются.
# https://github.com/ideav/crm/issues/5873
#
# Запуск: php experiments/guest-forbidden-5873.test.php (в гейте — через одноимённый .test.js)
# Функции Guest_forbidden_action и aiAgentCurrentUser берутся из index.php как есть.

$src = file_get_contents(__DIR__."/../index.php");
$code = "";
foreach(array("aiAgentCurrentUser", "Guest_forbidden_action") as $fn){
    if(!preg_match('/^function '.$fn.'\(.*?^\}/ms', $src, $m)){
        echo "FAIL: в index.php нет функции $fn\n";
        exit(1);
    }
    $code .= $m[0]."\n";
}
eval($code);

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}
function forbidden_for($user, $a, $com){
    $GLOBALS["GLOBAL_VARS"] = array("user" => $user);
    return Guest_forbidden_action($a, $com);
}

$closed = array(
    "_m_fetchurl" => array("", "db", "_m_fetchurl"),
    "_m_action"   => array("", "db", "_m_action", "123"),
    "_mail"       => array("", "db", "_mail"),
    "_mcp_token"  => array("", "db", "_mcp_token"),
    "_mcp_revoke" => array("", "db", "_mcp_revoke"),
    "ai"          => array("", "db", "ai", "chat"),
);
foreach($closed as $a => $com){
    $path = implode("/", array_slice($com, 2));
    expect(forbidden_for("guest", $a, $com) === TRUE, "guest: $path запрещено");
    expect(forbidden_for("Guest", $a, $com) === TRUE, "Guest (регистр): $path запрещено");
    expect(forbidden_for("", $a, $com) === TRUE, "без пользователя: $path запрещено");
    expect(forbidden_for("admin", $a, $com) === FALSE, "вошедший admin: $path разрешено");
    expect(forbidden_for("ivan", $a, $com) === FALSE, "вошедший ivan: $path разрешено");
}
expect(forbidden_for("guest", "ai", array("", "db", "ai")) === TRUE, "guest: /ai без подпути (уходит в ai/chat) запрещено");

$open = array(
    "object" => array("", "db", "object", "18"),
    "report" => array("", "db", "report", "5"),
    "xsrf"   => array("", "db", "xsrf"),
    "_m_set" => array("", "db", "_m_set", "1"),
    "ai"     => array("", "db", "ai", "agent"),
);
foreach($open as $a => $com){
    $path = implode("/", array_slice($com, 2));
    expect(forbidden_for("guest", $a, $com) === FALSE, "guest: $path не закрывается этим запретом (гранты решают сами)");
}

echo $failures ? "\n$failures FAIL\n" : "\nOK\n";
exit($failures ? 1 : 0);

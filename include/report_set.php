<?php
# Применение «Присвоить» (SET) запроса: план изменений, собранный подготовкой в Compile_Report
# ($set_update), раскладывается в список типизированных операций и исполняется по порядку (#5889).
#
# $set_update[$key] — изменения одной SET-колонки запроса:
#   id[$i] = $n        цель $i (id записи, 0 — новая) для строки выборки $n
#   val[$n]            новое значение (нет — колонка-ссылка, цель ссылки в t[$n])
#   t[$n], tList[$n]   тип / цель ссылки; tList — все цели мультиссылки
#   up[$n], ord[$n]    куда вставлять новую запись (ord есть только у новой)
#   new_id[$n]         ключ, под которым id новой записи ждут реквизиты (new_id_needed)
#   delete[$n]         удалить запись $i
#   tListPending[$n]   справочные значения, которые надо создать (placeholder < 0 => значение)
#
# Операции плана (поле op):
#   column   — начало колонки; ref_new = TRUE — сначала создать её справочные значения и
#              заменить placeholder-id на настоящие
#   create   — новая запись (и сиблинги мультиссылки)
#   ord      — порядок записи (колонка .ord)
#   delete   — удалить запись
#   ref      — сменить цель ссылки
#   val      — сменить значение
# Решение «значение не изменилось — не писать» принимается при исполнении: оно сравнивает с
# отображаемым значением, которое меняют предыдущие операции.

# Применяет ли вызов запроса $id свои изменения: подтверждённый вызов (confirmed) или запрос с
# EXECUTE, и вызов идёт не в режиме «только выборка». Одно условие на заголовок колонки
# «Выполнено», применение SET и транзакцию InTransaction.
function Report_set_commits($id){
	if(!empty($GLOBALS["REPORT_SELECT_ONLY"]))
		return FALSE;
	return isset($_REQUEST["confirmed"]) || isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["EXECUTE"]);
}

# Режим «только выборка» (#5889, шаг 5): запрос $id исполняется с параметрами $req и только
# читает. SET не применяется даже у запроса с EXECUTE, InTransaction не открывает транзакцию,
# запросы, вызванные изнутри, тоже только читают. Состояние запроса $id (план, кеш last_res,
# данные) на время вызова откладывается и потом возвращается: выборка читает базу заново и
# не оставляет кеша вызвавшему. Вывод вызова отбрасывается. Ответ — строки выборки
# ($blocks["_data_col"][$id]: колонка => значения).
function Report_select_only($id, $req, $block){
	unset($req["confirmed"], $req["RECORD_COUNT"]);	# RECORD_COUNT завершает запрос ответом-числом
	$saved = array("request" => $_REQUEST
		, "rep" => isset($GLOBALS["STORED_REPS"][$id]) ? $GLOBALS["STORED_REPS"][$id] : NULL
		, "data" => isset($GLOBALS["blocks"]["_data_col"][$id]) ? $GLOBALS["blocks"]["_data_col"][$id] : NULL);
	$_REQUEST = $req;
	$GLOBALS["REPORT_SELECT_ONLY"] = (isset($GLOBALS["REPORT_SELECT_ONLY"]) ? $GLOBALS["REPORT_SELECT_ONLY"] : 0) + 1;
	unset($GLOBALS["STORED_REPS"][$id], $GLOBALS["blocks"]["_data_col"][$id]);
	ob_start();
	try{
		Compile_Report($id, $block, TRUE, TRUE);
		return isset($GLOBALS["blocks"]["_data_col"][$id]) && is_array($GLOBALS["blocks"]["_data_col"][$id])
			? $GLOBALS["blocks"]["_data_col"][$id] : array();
	}
	finally{
		ob_end_clean();
		if(--$GLOBALS["REPORT_SELECT_ONLY"] <= 0)
			unset($GLOBALS["REPORT_SELECT_ONLY"]);
		$_REQUEST = $saved["request"];
		unset($GLOBALS["STORED_REPS"][$id], $GLOBALS["blocks"]["_data_col"][$id]);
		if($saved["rep"] !== NULL)
			$GLOBALS["STORED_REPS"][$id] = $saved["rep"];
		if($saved["data"] !== NULL)
			$GLOBALS["blocks"]["_data_col"][$id] = $saved["data"];
	}
}

# План: порядок операций совпадает с порядком записи в базу.
function Report_set_plan($set_update, $fields){
	$ops = array();
	foreach($set_update as $key => $value){
		$ops[] = array("op" => "column", "key" => $key, "ref_new" => isset($value["tListPending"]));
		foreach($value["id"] as $i => $n){
			if(isset($value["ord"][$n]))
				$op = "create";
			elseif(substr($fields[$key], -4) === ".ord")
				$op = "ord";
			elseif(isset($value["delete"][$n]))
				$op = "delete";
			elseif(!isset($value["val"][$n]))
				$op = "ref";
			else
				$op = "val";
			$ops[] = array("op" => $op, "key" => $key, "i" => $i, "n" => $n);
		}
	}
	return $ops;
}

# Создать справочные значения колонки один раз на значение (без учёта регистра, #2780) и заменить
# placeholder-id в t/tList на созданные, чтобы обновление ссылки не записало отрицательный id.
function Report_set_ref_new(&$value, &$dsRefs){
	$pendingIdMap = array();
	$insertedByValKey = array();
	foreach($value["tListPending"] as $pendingRec => $pendingEntries){
		foreach($pendingEntries as $placeholder => $pending){
			$placeholder = (int)$placeholder;
			if(isset($pendingIdMap[$placeholder]))
				continue;
			$pendingValKey = function_exists('mb_strtolower') ? mb_strtolower($pending["val"], 'UTF-8') : strtolower($pending["val"]);
			$valKey = $pending["refOrig"]."\0".$pendingValKey;
			if(isset($insertedByValKey[$valKey])){
				$pendingIdMap[$placeholder] = $insertedByValKey[$valKey];
			}
			else{
				$newId = Insert(1, 1, $pending["refOrig"], $pending["val"], "Insert new Ref by val");
				$insertedByValKey[$valKey] = $newId;
				$pendingIdMap[$placeholder] = $newId;
			}
			$mappedId = $pendingIdMap[$placeholder];
			if(isset($dsRefs[$placeholder]) && !isset($dsRefs[$mappedId]))
				$dsRefs[$mappedId] = $dsRefs[$placeholder];
		}
	}
	if(!empty($pendingIdMap)){
		if(isset($value["t"]))
			foreach($value["t"] as $rec => $tv)
				if(isset($pendingIdMap[(int)$tv]))
					$value["t"][$rec] = $pendingIdMap[(int)$tv];
		if(isset($value["tList"]))
			foreach($value["tList"] as $rec => $tlist)
				foreach($tlist as $tk => $tv)
					if(isset($pendingIdMap[(int)$tv]))
						$value["tList"][$rec][$tk] = $pendingIdMap[(int)$tv];
	}
	unset($value["tListPending"]);
}

# Исполнить план. Меняет базу и отображаемые значения запроса ($blocks["_data_col"]).
# $curLineOld — колонки, у которых SET задан формулой по старому значению: пишутся всегда.
function Report_set_apply($id, $set_update, $ops, $names, $curLineOld, &$dsRefs, &$new_id_needed){
	global $blocks, $z;
	$created = array();
	foreach($ops as $o){
		$key = $o["key"];
		$value = &$set_update[$key];
		if($o["op"] === "column"){
			trace(" Execute ".count($value["id"]));
			if($o["ref_new"])
				Report_set_ref_new($value, $dsRefs);
			unset($value["_pendingByVal"], $value["_resolvedByVal"]);
			unset($value);
			continue;
		}
		$i = $o["i"];
		$n = $o["n"];
		$col = $names[$key];
		trace(" i=$i n=$n key=$key ord[n]=".(isset($value["ord"][$n]) ? $value["ord"][$n] : ""));
		trace("_  The old value for ".$names[$key]." is ".$blocks["_data_col"][$id][$col][$n]);
		if($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC]&&$GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]
				&&$GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key] == 'abn_URL')
			$blocks["_data_col"][$id][$col][$n] = ""; # The old val lost with CURL
		switch($o["op"]){
		case "create":
			$blocks["_data_col"][$id][$col][$n] = $value["val"][$n];
			trace("A new record under ".$value["up"][$n]);
			if(isset($new_id_needed[$value["up"][$n]])) # Fetch the new ID of our parent
				$value["up"][$n] = $new_id_needed[$value["up"][$n]];
			# One row with the prepared value as is: text is never split (issue #5463),
			# a Ref carries its target in t, extra multi-ref targets come from tList
			$v = $value["val"][$n];
			$ord = $value["ord"][$n] == 0 ? Calc_Order($value["up"][$n], $value["t"][$n]) : $value["ord"][$n];
			$idKey = $key."_".(isset($value["new_id"][$n]) ? $value["new_id"][$n] : "");
			$link = isset($value["link"][$n]) ? $value["link"][$n] : NULL;
			if(isset($new_id_needed[$idKey]) || $link){	# Save the new ID in case some Reqs or the link need to know it
				$newId = Insert($value["up"][$n], $ord++, $value["t"][$n], $v, "INSERT new rec, get ID");
				if(isset($new_id_needed[$idKey]))
					$new_id_needed[$idKey] = $newId;
				if($link){
					Report_set_link_apply($link, $newId);
					$created[] = array($value["t"][$n], $newId);	# запись по флагу LinkCreated — как _m_new
				}
			}
			else
				Insert_batch($value["up"][$n], $ord++, $value["t"][$n], $v, "INSERT new rec ($n)");
			trace("  ref ".$GLOBALS["STORED_REPS"][$id]["ref_typ"][$v]);
			if(isset($GLOBALS["STORED_REPS"][$id]["ref_typ"][$v])){
				trace("  new ref v=".$value["val"][$n]." t=".$value["t"][$n]." rv=".$dsRefs[$value["val"][$n]]." rt=".$dsRefs[$value["t"][$n]]);
				$blocks["_data_col"][$id][$col][$n] = $dsRefs[$value["t"][$n]];
			}
			# issue #2767: fan out the rest of the resolved multi-ref ids as sibling rows
			if(isset($value["tList"][$n]) && count($value["tList"][$n]) > 1){
				trace("tList in place");
				$extraOrd = Calc_Order($value["up"][$n], $value["val"][$n]);
				foreach(array_slice($value["tList"][$n], 1) as $extraT)
					Insert_batch($value["up"][$n], $extraOrd++, $extraT, $value["val"][$n], "INSERT extra Ref for multi");
			}
			Insert_batch("", "", "", "", "Flush Insert new Ref by val");
			break;
		case "ord":
			Exec_sql("UPDATE $z SET ord=".(int)$value["val"][$n]." WHERE id=$i", "UPDATE Ord");
			break;
		case "delete":
			$blocks["_data_col"][$id][$col][$n] = "";
			Delete($i);
			break;
		case "ref":
			if(($blocks["_data_col"][$id][$col][$n] !== $dsRefs[$value["t"][$n]]) || isset($curLineOld[$key]) || isset($value["tList"][$n])){
				$blocks["_data_col"][$id][$col][$n] = $dsRefs[$value["t"][$n]];
				Exec_sql("UPDATE $z SET t=".$value["t"][$n]." WHERE id=$i", "UPDATE Ref");
			}
			break;
		case "val":
			if(($blocks["_data_col"][$id][$col][$n] !== $value["val"][$n]) || isset($curLineOld[$key])){
				if(isset($GLOBALS["STORED_REPS"][$id]["params"][REP_HREFS]) && !isset($GLOBALS["STORED_REPS"]["parents"][$value["val"][$n]]))
					$blocks["_data_col"][$id][$col][$n] = "<a target=\"$key\" href=\"/$z/edit_obj/$i\">".$value["val"][$n]."</a>";
				else
					$blocks["_data_col"][$id][$col][$n] = $value["val"][$n];
				Update_Val($i, Format_Val($GLOBALS["BT"][$GLOBALS["STORED_REPS"][$id]["base_out"][$key]], $value["val"][$n]));
			}
			else
				trace(" value not changed: ".$dsRefs[$value["val"][$n]]);
			break;
		}
		unset($value);
	}
	foreach($created as $c)	# реквизиты из SET уже записаны
		Report_set_created_finish($c[0], $c[1]);
}

# Подготовка SET (Compile_Report, «Prepare the UPDATE list»): для строки выборки $rec и SET-колонки
# $key — значение, цель записи и разрешение ссылок. Результат копится в $set_update.

# Значение SET из формулы колонки: [THIS] — показанное значение колонки, CURL.путь — поле ответа
# CURL, substring([THIS],с[,длина]). Иначе $row["u$key"] остаётся вычисленным в SQL.
function Report_set_value($id, $key, $setVal, &$row, $curl){
	global $blocks;
	if($setVal === "[THIS]")
		$row["u$key"] = end($blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["head"][$key]]);
	elseif(isset($curl) && (substr($setVal, 1, 5) === "CURL."))
		$row["u$key"] = getJsonVal(substr($setVal, 6, -1), $curl);
	elseif(preg_match("/^substring\(\[THIS\],(-*\d+)\)$/mi", $setVal, $substr)){
		$row["u$key"] = mb_substr(end($blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["head"][$key]]),$substr[1]);
		trace("row[ukey] ".$row["u$key"]);
	}
	elseif(preg_match("/^substring\(\[THIS\],(-*\d+),(-*\d+)\)$/mi", $setVal, $substr)){
		$row["u$key"] = mb_substr(end($blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["head"][$key]]),$substr[1],$substr[2]);
		trace("row[ukey] ".$row["u$key"]);
	}
}

# Цель записи: существующая запись $row["i$key"] или новая под родителем.
# Новая: родитель — запись выборки ($row["i<тип родителя>"]), 1 для независимой, либо запись,
# которую создаёт другая SET-колонка в этой же строке (тогда её id ждут в $new_id_needed).
# Возвращает array(i, new, typ, u, o, link): i — id цели (у новой — родитель; у новой записи
# связанной таблицы — "L<id исходной>"), u/o — up и порядок новой (o = 0 — порядок вычислить при
# вставке), link — ссылка, которую поставить новой записи связанной таблицы (Report_set_link);
# NULL — родителя пока нет, строку подготовить позже; строка — запись не создавать, это причина.
function Report_set_target($id, $key, $row, $rec, &$set_update, &$new_id_needed){
	$typ = $GLOBALS["STORED_REPS"][$id]["types"][$key];
	$parent = isset($GLOBALS["STORED_REPS"]["parents"][$typ]) ? $GLOBALS["STORED_REPS"]["parents"][$typ] : 0;
	$u = $o = $link = NULL;
	if($new = ($row["i$key"] == 0))	# Is it a new rec?
	{
		$o = 1;
		if($parent == 0)	# We are parent
		{
			trace("_ We are parent");
			if(isset($GLOBALS["STORED_REPS"][$id]["PARENT"][$typ]))	# and somebody's array Req
			{	# Get our parent's ID
				$u = $row["i".$GLOBALS["STORED_REPS"][$id]["PARENT"][$typ]];
				$o = 0; # We'll need the Order value
			}
			else{	# we are no one's Req
				$u = 1;
				$link = Report_set_link($id, $key, $row);	# связанная таблица: своя запись на исходную
				if(is_string($link))
					return $link;
			}
		}
		else	# We are a Req
			$u = $row["i$parent"];
		if($u == 0)	# Our parent doesn't exist yet
		{
			trace("_ Our parent doesn't exist yet");
			if(isset($set_update))
				foreach($set_update as $upd => $col) // Find the column where our parent is being created
					if(isset($col["t"]))
						if(isset($col["t"][$rec]))
							if(($col["t"][$rec] == $parent) && isset($col["new_id"][$rec]))
							{
								trace("__ Our parent will be");
								$u = $upd."_".$col["new_id"][$rec];
								trace("__ Our parent will be $u");
								$new_id_needed[$u] = "";	# Mark the parent ID required to save for it's Up for our Req
								break;
							}
			if($u == 0) // If no parent to be created, though we need a parent ID for this Req
			{
				trace("__ no parent to be created, though we need a parent ID for this Req");
				return NULL;
			}
		}
		$i = is_array($link) ? "L".$link["src"] : $u;	# новая связанная запись — одна на исходную
		if(!isset($set_update[$key]["id"][$i]))
			$set_update[$key]["new_id"][$rec] = $i;	# Form the Link to new ID, in case we'll need it
	}
	else
		$i = $row["i$key"];
	return array($i, $new, $typ, $u, $o, $link);
}

# Ссылка: $row["u$key"] — id записи справочника или текст. Текст мультиссылки раскладывается на
# слова; каждое ищется в справочнике (один SELECT на слово за подготовку, #2776, без учёта регистра,
# #2780), ненайденное получает placeholder < 0 и попадает в tListPending — его создаст применение.
# В $row["u$key"] остаётся первая цель, все цели — в tList; названия целей — в $dsRefs.
function Report_set_ref($id, $key, $typ, $rec, &$row, &$set_update, &$dsRefs){
	global $z;
	$refOrig = $GLOBALS["STORED_REPS"][$id]["ref_typ"][$typ];
	trace("Our type is ".$row["u$key"]." orig is $refOrig");
	if(!isset($dsRefs[$row["u$key"]]))
		if(is_numeric($row["u$key"]))
			if($dsRef = mysqli_fetch_array(Exec_sql("SELECT val FROM $z WHERE t=$refOrig AND up>0 AND id=".$row["u$key"], "Seek Ref by ID")))
				$dsRefs[$row["u$key"]] = $dsRef["val"];
	if(!isset($dsRefs[$row["u$key"]]) && !is_numeric($row["u$key"]) && strlen((string)$row["u$key"]))
		if(preg_match_all('/[а-яА-Яa-zA-Z0-9\s]+/u', (string)$row["u$key"], $refItems)){
			$refIds = $refSeen = $refPending = array();
			foreach($refItems[0] as $refItem){
				$refItem = trim($refItem);
				if($refItem === "")
					continue;
				$refItemKey = function_exists('mb_strtolower') ? mb_strtolower($refItem, 'UTF-8') : strtolower($refItem);
				if(isset($set_update[$key]["_resolvedByVal"][$refOrig][$refItemKey])){
					$refResolvedId = $set_update[$key]["_resolvedByVal"][$refOrig][$refItemKey];
				}
				elseif(isset($set_update[$key]["_pendingByVal"][$refOrig][$refItemKey])){
					$refResolvedId = $set_update[$key]["_pendingByVal"][$refOrig][$refItemKey];
				}
				else{
					$refItemEsc = addslashes($refItem);
					if($refRow = mysqli_fetch_array(Exec_sql("SELECT id, val FROM $z WHERE t=$refOrig AND up>0 AND val='$refItemEsc' LIMIT 1", "Seek Ref by val"))){
						$refResolvedId = (int)$refRow["id"];
						$set_update[$key]["_resolvedByVal"][$refOrig][$refItemKey] = $refResolvedId;
					}
					else{
						if(!isset($GLOBALS["_pendingRefSeq"]))
							$GLOBALS["_pendingRefSeq"] = 0;
						$GLOBALS["_pendingRefSeq"]++;
						$refResolvedId = -$GLOBALS["_pendingRefSeq"];
						$set_update[$key]["_pendingByVal"][$refOrig][$refItemKey] = $refResolvedId;
						$refPending[$refResolvedId] = array("val" => $refItem, "refOrig" => $refOrig);
					}
				}
				if(!isset($refSeen[$refResolvedId])){
					$refIds[] = $refResolvedId;
					$refSeen[$refResolvedId] = true;
					$dsRefs[$refResolvedId] = $refItem;
				}
			}
			if(count($refIds)){
				$row["u$key"] = $refIds[0];
				if(count($refIds) > 1)
					$set_update[$key]["tList"][$rec] = $refIds;
				if(count($refPending))
					$set_update[$key]["tListPending"][$rec] = $refPending;
			}
		}
}

# Сборка SQL (Compile_Report, шаг 4 #5889): что SET-колонка $key добавляет в запрос.
# $pfx — префиксы полей этого исполнения: array(p, pi, pr, pu) — "a","i","r","u" для запроса и
# "a$id_", "i$id_"… для вложенного. Части запроса ($field_names, $displayName, $displayVal,
# $joined, $fields, $names) меняются по ссылке так же, как раньше в теле Compile_Report.

# SET-колонка в SELECT: i{кол} — id записи, которую меняем (у ссылки — id реквизита-ссылки r…),
# u{кол} — новое значение, вычисленное в SQL, i{родитель} — id записи родителя $par, если
# колонка не из главной таблицы своего родителя.
function Report_set_select($id, $key, $par, $typ, $alias, $par_alias, $master, $field, $pfx,
		&$field_names, &$displayName, &$displayVal, &$joined, &$fields, &$names){
	list($p, $pi, $pr, $pu) = $pfx;
	trace("REP_COL_SET for $key - ".$GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]);
	# Fetch the ID to update the value
	$displayName["$pi$key"] = "$pi$key";
	$target = isRef($id, $par, $typ) ? "$pr$alias.id" : "$p$alias.id";
	$field_names["$pi$key"] = "$target $pi$key";
	if($master == $par_alias)
	{
		$joined["$p$par_alias"]["$pi$key"] = "";
		$displayVal["$pi$key"] = $target;
	}
	else
	{
		$joined["$p$par_alias"]["$pi$key"] = "$target $pi$key";
		$displayVal["$pi$key"] = "";
	}
	$fields["$pi$key"] = "$p$alias.id";
	$names["$pi$key"] = "$pi$key";

	$update_val = BuiltIn($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]);
	if($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key] != $update_val)
		$update_val = "'$update_val'";	# BuiltIn gave something, freeze the result
	elseif(mb_strpos($update_val,"[THIS]") !== FALSE)
		$update_val = str_replace("[THIS]", $field, $update_val);
	$field_names["$pu$key"] = "$update_val $pu$key";
	$displayVal["$pu$key"] = $update_val;
	$displayName["$pu$key"] = "$pu$key";
	$fields["$pu$key"] = "$pu$alias.id";
	$names["$pu$key"] = "$pu$key";

	if(!isset($field_names["$pi$par"]) && ($par != $typ))
	{
		$field_names["$pi$par"] = "$p$par.id $pi$par";
		$displayName["$pi$par"] = "$pi$par";
		$displayVal["$pi$par"] = "$p$par".($par == $master ? "." : "_")."id";
		if($master == $par_alias)
			$joined["$p$par_alias"]["$pi$par"] = "";
		elseif(strpos(implode(" ", $joined["$p$par_alias"]), "$p$par".($par == $master ? "." : "_")."id") === false)
			$joined["$p$par_alias"]["$pi$par"] = "$p$par.id $p$par".($par == $master ? "." : "_")."id";
		$fields["$pi$par"] = "$p$par.id";
		$names["$pi$par"] = "$pi$par";
	}
}

# SET-колонка не главной таблицы: строка выборки нужна, даже если подходящей записи нет — тогда
# SET её создаст. $moveFilter — у колонки есть фильтр: он уходит из WHERE в ON таблицы $typ
# ($tables) и её соединения с главной ($joinedOn). Для подчинённой таблицы в SELECT добавляется
# id родителя i{PARENT}: под ним создаётся новая запись.
function Report_set_on($id, $key, $typ, $p, $par_alias, $master, $moveFilter,
		&$tables, &$joinedOn, &$filters, &$masterFilters, &$field_names, &$displayName, &$displayVal, &$joined){
	if($moveFilter)
	{
		$tables[$typ] .= $filters[$key];	# Move the condition from WHERE to JOIN
		$joinedOn["$p$par_alias"] .= $masterFilters[$key];
		unset($filters[$key]);
		unset($masterFilters[$key]);
	}
	if(!isset($GLOBALS["STORED_REPS"][$id]["PARENT"][$typ]))
		return;
	$par_id = $GLOBALS["STORED_REPS"][$id]["PARENT"][$typ];
	if(strpos($field_names[$key], "a$par_id.id i$par_id")) # Already fetching the parent ID
		return;
	$field_names[$key] .= ", a$par_id.id i$par_id";	# Fetch parent ID to create a req
	if($moveFilter)
	{
		$displayVal["i$par_id"] = $par_id == $master ? "a$par_id.id, a$par_id.id i$par_id" : "i$par_id";
		$joined["a$par_id"]["a$par_id.id"] = "a$par_id.id i$par_id ";
	}
	else
	{
		$displayName["i$par_id"] = "i$par_id";
		$displayVal["i$par_id"] = "a$par_id.id";
		$joined["a$par_id"]["a$par_id.id"] = "a$par_id.id";
	}
}

# Связанная таблица (#5889, шаг 6): таблица запроса, присоединённая к исходной ссылкой, а не как
# подчинённая. SET на её главной колонке, когда связанной записи нет (JOIN и фильтры колонок
# связанной таблицы ничего не нашли), создаёт запись для каждой исходной записи выборки и ставит
# ссылку по реквизиту, по которому построен JOIN. Ссылка — строка таблицы: up — владелец
# реквизита, t — цель, val — id реквизита.
#   out — исходная ссылается на связанную: up = исходная, t = новая;
#   in  — связанная ссылается на исходную: up = новая, t = исходная.

# Включается флагом запроса LinkCreated (BOOLEAN, ищется по имени, как InTransaction). Без флага
# сборка JOIN связь не запоминает: SET создаёт запись связанной таблицы up=1 без ссылки.
# На это рассчитаны запросы, которые каждый раз создают новую запись
# (cron_regular базы solutions, #5850): прошлая запись без ссылки в выборку не попадает.

# Сборка JOIN: таблица $par_alias присоединена к исходной. $src — выражение id исходной записи во
# внешнем SELECT, $refs — сколько реквизитов-ссылок между таблицами (больше одного и реквизит не
# выбран колонкой — связь неоднозначна). $dir = manual — JOIN задан в запросе вручную.
function Report_set_link_join($id, $par_alias, $dir, $req, $src, $refs){
	if(!Report_flag($id, "LinkCreated"))
		return;
	$link = array("dir" => $dir, "req" => (int)$req, "src" => $src);
	if($dir === "manual")
		$link["skip"] = "таблица присоединена условием JOIN ON, ссылку не поставить";
	elseif($refs > 1)
		$link["skip"] = "между таблицами несколько ссылок, связь неоднозначна";
	$GLOBALS["STORED_REPS"][$id]["LINK"][$par_alias] = $link;
}

# SET на главной колонке связанной таблицы: s{кол} — id исходной записи строки выборки. Колонка
# различает строки выборки по исходной записи и под DISTINCT: у каждой исходной своя новая запись.
function Report_set_link_select($id, $key, $typ, $par, $par_alias, &$field_names, &$displayName, &$displayVal, &$fields, &$names){
	if(($typ != $par) || !isset($GLOBALS["STORED_REPS"][$id]["LINK"][$par_alias])
			|| isset($GLOBALS["STORED_REPS"][$id]["PARENT"][$typ]) || isset($GLOBALS["STORED_REPS"]["parents"][$typ]))
		return;
	$link = $GLOBALS["STORED_REPS"][$id]["LINK"][$par_alias];
	$GLOBALS["STORED_REPS"][$id]["LINK_KEY"][$key] = $link;
	if(isset($link["skip"]))
		return;
	$field_names["s$key"] = $link["src"]." s$key";
	$displayVal["s$key"] = $link["src"];
	$displayName["s$key"] = "s$key";
	$fields["s$key"] = $link["src"];	# как i{кол}: в GROUP BY агрегатного запроса
	$names["s$key"] = "s$key";
}

# Сколько реквизитов-ссылок таблицы $from на таблицу $to среди таблиц запроса
function Report_set_link_refs($id, $from, $to){
	return isset($GLOBALS["STORED_REPS"][$id]["ref_reqs"][$from][$to]) ? count($GLOBALS["STORED_REPS"][$id]["ref_reqs"][$from][$to]) : 1;
}

# Подготовка: новая запись связанной таблицы в строке $row. NULL — колонка не из связанной таблицы
# (запись создаётся как раньше, up=1 без ссылки); строка — причина не создавать; иначе
# array(dir, req, src, auto): auto = FALSE — ссылку ставит явная SET-колонка этого реквизита.
function Report_set_link($id, $key, $row){
	global $z;
	if(!isset($GLOBALS["STORED_REPS"][$id]["LINK_KEY"][$key]))
		return NULL;
	$link = $GLOBALS["STORED_REPS"][$id]["LINK_KEY"][$key];
	if(isset($link["skip"]))
		return $link["skip"];
	$src = isset($row["s$key"]) ? (int)$row["s$key"] : 0;
	if($src <= 0)
		return "нет исходной записи";
	$explicit = array_search($link["req"], $GLOBALS["STORED_REPS"][$id]["types"]);
	if(($explicit !== FALSE) && !isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$explicit]))
		$explicit = FALSE;
	if($link["dir"] === "out"){
		if($explicit !== FALSE)
			return "ссылку задаёт колонка «".$GLOBALS["STORED_REPS"][$id]["head"][$explicit]."»";
		if(!isset($GLOBALS["MULTI"][$link["req"]])
				&& mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE up=$src AND val='".$link["req"]."' LIMIT 1", "Seek the source link")))
			return "у записи #$src уже есть ссылка, связанная запись не проходит фильтры запроса";
	}
	return array("dir" => $link["dir"], "req" => $link["req"], "src" => $src, "auto" => $explicit === FALSE);
}

# Применение: ссылка между новой записью $newId и исходной.
function Report_set_link_apply($link, $newId){
	if(!$link["auto"])
		return;
	if($link["dir"] === "out")
		Insert($link["src"], 1, $newId, $link["req"], "Link the source to the new linked record");
	else
		Insert($newId, 1, $link["src"], $link["req"], "Link the new linked record to the source");
}

# Есть ли в плане новые записи связанных таблиц
function Report_set_links($set_update){
	foreach($set_update as $value)
		if(!empty($value["link"]))
			return TRUE;
	return FALSE;
}

# Запрос, который создаёт записи связанных таблиц или запись на пустой выборке, исполняется по одному: «записи нет» проверяет
# выборка, а создаёт применение, и второй вызов между ними создал бы дубль. Блокировка берётся до
# выборки и держится до конца HTTP-запроса — в реестре UniqueKeyLock (снимает UniqueKeyUnlock).
function Report_set_link_lock($id){
	if((empty($GLOBALS["STORED_REPS"][$id]["LINK_KEY"]) && !Report_set_empty_flag($id))
			|| !isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET]) || !Report_set_commits($id))
		return;
	$name = "rs_".md5($GLOBALS["z"]."|".(int)$id);
	if(isset($GLOBALS["UNIQUE_LOCKS"][$name]))
		return;
	$row = mysqli_fetch_array(Exec_sql("SELECT GET_LOCK('$name', ".UNIQUE_LOCK_WAIT.")", "Lock the linked records of the report"));
	if(!$row || (string)$row[0] !== "1")
		my_die(t9n("[RU]Этот запрос сейчас выполняется другим вызовом, повторите позже[EN]This report is being executed by another call, try again later"), "409 Conflict");
	$GLOBALS["UNIQUE_LOCKS"][$name] = TRUE;
}

# Пустая выборка (#5889, шаг 7). Запрос с флагом CreateIfEmpty (признак ищется по имени, как
# InTransaction), который применяет изменения, на пустой выборке создаёт одну запись главной
# таблицы с реквизитами из SET. Строки нет, поэтому значения SET без ссылок на колонки: константы,
# встроенные значения, выражения без таблиц; остальное считается пустым и не пишется. Ссылка
# пишется только по id. Затем Compile_Report перечитывает выборку в той же транзакции: найденная
# строка идёт обычным путём (связанные и подчинённые записи — для неё), пустая — откат и ошибка.

# Стоит ли у запроса флаг CreateIfEmpty
function Report_set_empty_flag($id){
	return Report_flag($id, "CreateIfEmpty");
}

# Стоит ли у запроса флаг-реквизит $name (BOOLEAN)
function Report_flag($id, $name){
	if(!isset($GLOBALS["STORED_REPS"][$id]["rep_params"][$name]))
		return FALSE;
	return Boolean_Store_Val(trim((string)$GLOBALS["STORED_REPS"][$id]["rep_params"][$name])) === "1";
}

# Создать запись на пустой выборке. $master — главная таблица запроса, $exe — верхнее исполнение
# (не подзапрос), $limit — LIMIT выборки: со смещением пустая страница — не пустая выборка.
# TRUE — запись создана, транзакция открыта (фиксирует Report_tx_commit("setempty$id")).
function Report_set_empty_create($id, $master, $exe, $limit){
	global $z;
	if(!$exe || !isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET]) || !Report_set_empty_flag($id) || !Report_set_commits($id))
		return FALSE;
	if(preg_match("/LIMIT\s+(\d+)\s*,/i", (string)$limit, $m) && ((int)$m[1] > 0))
		return FALSE;
	if(!is_numeric($master) || ((int)$master <= 0))	# главная таблица под псевдонимом
		return FALSE;
	$master = (int)$master;
	if(mysqli_fetch_array(Exec_sql("SELECT d.id FROM $z d JOIN $z p ON p.id=d.up AND p.up=0 WHERE d.t=$master LIMIT 1", "Is the master table subordinate")))
		return FALSE;	# подчинённая: родитель неизвестен
	$main = NULL;
	$reqs = array();
	foreach($GLOBALS["STORED_REPS"][$id][REP_COL_SET] as $key => $setVal){
		$typ = isset($GLOBALS["STORED_REPS"][$id]["types"][$key]) ? $GLOBALS["STORED_REPS"][$id]["types"][$key] : NULL;
		if($typ == $master)
			$main = Report_set_empty_value($id, $key, $setVal);
		elseif(isset($GLOBALS["STORED_REPS"]["parents"][$typ]) && ($GLOBALS["STORED_REPS"]["parents"][$typ] == $master))
			$reqs[$key] = Report_set_empty_value($id, $key, $setVal);
	}
	if(($main === NULL) && !count(array_filter($reqs, function($v){ return ($v !== NULL) && ($v !== ""); })))
		return FALSE;	# SET главной таблицы пуст — создавать нечего
	if(!isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["EXECUTE"]))
		check();	# confirmed — XSRF до записи, как у применения SET
	if(!isset($GLOBALS["REPORT_TX"]))
		Write_tx_begin("setempty$id");
	$newId = Insert(1, 1, $master, $main === NULL ? "" : $main, "INSERT the record for the empty report");
	foreach($reqs as $key => $v){
		if($v === NULL || $v === "")
			continue;
		$typ = $GLOBALS["STORED_REPS"][$id]["types"][$key];
		if(isset($GLOBALS["STORED_REPS"][$id]["ref_typ"][$typ])){	# ссылка — только по id
			if(ctype_digit((string)$v) && ((int)$v > 0))
				Insert($newId, 1, (int)$v, $typ, "INSERT a Ref of the record for the empty report");
		}
		else
			Insert($newId, 1, $typ, $v, "INSERT a Req of the record for the empty report");
	}
	Report_set_created_finish($master, $newId, FALSE);	# как запись _m_new; проверки и триггеры — Report_set_empty_hooks
	$GLOBALS["STORED_REPS"][$id]["EMPTY_CREATED"] = array($master, $newId);
	trace("Empty report: created #$newId");
	return TRUE;
}

# Значение SET-колонки $key без строки выборки: NULL — не вычислить или пусто.
function Report_set_empty_value($id, $key, $setVal){
	$v = BuiltIn($setVal);
	if($v == $setVal){	# не встроенное — выражение SQL без таблиц
		if(mb_strpos($setVal, "[THIS]") !== FALSE)
			return NULL;
		$res = Exec_sql("SELECT ".$setVal, "Evaluate SET for the empty report", TRUE, FALSE);
		if(gettype($res) === "string" || !($row = mysqli_fetch_array($res)))
			return NULL;
		$v = $row[0];
	}
	if($v === NULL || $v === "")
		return NULL;
	$base = isset($GLOBALS["STORED_REPS"][$id]["base_in"][$key]) ? $GLOBALS["STORED_REPS"][$id]["base_in"][$key] : NULL;
	return Format_Val(isset($GLOBALS["BT"][$base]) ? $GLOBALS["BT"][$base] : NULL, $v);
}

# Запись, которую создал запрос с флагом (LinkCreated — запись связанной таблицы, CreateIfEmpty —
# запись на пустой выборке), проходит то же, что запись _m_new (#5889, решение 6): незаполненные
# реквизиты получают значения по умолчанию, обязательные проверяются, затем идут проверки и
# триггеры CREATE колонок-кнопок. Права не проверяются: грант на запрос и есть разрешение
# (решение 8). Отказ (my_die) откатывает транзакцию записи — setlink/setempty или InTransaction.
# Зовётся после того, как записаны все реквизиты из SET. $hooks = FALSE — проверки и триггеры
# позже (Report_set_empty_hooks): запись пустой выборки ещё может быть откачена.
function Report_set_created_finish($typ, $newId, $hooks = TRUE){
	global $z;
	$typ = (int)$typ;
	$newId = (int)$newId;
	$meta = array();
	$ds = Exec_sql("SELECT a.id, a.val attrs, refs.id ref_id, CASE WHEN refs.id IS NULL THEN typs.t ELSE refs.t END base_typ"
		." FROM $z a LEFT JOIN $z typs ON typs.id=a.t AND a.t!=1 LEFT JOIN $z refs ON refs.id=typs.t AND refs.t!=refs.id"
		." WHERE a.up=$typ AND NOT (a.t=a.up AND a.ord=0) ORDER BY a.ord", "Reqs of the type of the created record");
	while($row = mysqli_fetch_array($ds))
		$meta[(int)$row["id"]] = $row;
	$req = array();	# t<реквизит> => значение, как $_REQUEST у _m_new
	$ds = Exec_sql("SELECT t, val FROM $z WHERE up=$newId", "Reqs of the record created by the report");
	while($row = mysqli_fetch_array($ds)){
		if(isset($meta[(int)$row["t"]]) && !$meta[(int)$row["t"]]["ref_id"])
			$req["t".(int)$row["t"]] = $row["val"];
		elseif(ctype_digit((string)$row["val"]) && isset($meta[(int)$row["val"]]) && $meta[(int)$row["val"]]["ref_id"])
			$req["t".(int)$row["val"]] = $row["t"];	# ссылка: t — цель, val — реквизит
	}
	foreach($meta as $key => $row){
		if(isset($req["t$key"]) || (isset($GLOBALS["REV_BT"][$row["base_typ"]]) && ($GLOBALS["REV_BT"][$row["base_typ"]] === "BUTTON")))
			continue;
		$attrs = FieldAttrsDefaultValue($row["attrs"]);
		if($attrs === "")
			continue;
		$v = Req_default_value($typ, $attrs);
		if(($v === NULL) || ((string)$v === ""))
			continue;
		if($row["ref_id"]){	# ссылка по умолчанию — только id
			if(!ctype_digit((string)$v) || ((int)$v <= 0))
				continue;
			Insert($newId, 1, (int)$v, $key, "Default Ref of the record created by the report");
		}
		else
			Insert($newId, 1, $key, Format_Val($row["base_typ"], $v), "Default Req of the record created by the report");
		$req["t$key"] = $v;
	}
	$missing = Required_missing($typ, $req, array(), TRUE);
	if(count($missing))
		my_die(t9n("[RU]Не заполнены обязательные поля[EN]Mandatory fields are empty").": ".implode(", ", $missing), "400 Bad Request");
	if($hooks)
		BtHookAfterWarn(BtHookBefore("new", $typ), $newId);
}

# Проверки и триггеры CREATE записи пустой выборки — когда повторная выборка её нашла
function Report_set_empty_hooks($id){
	if(!isset($GLOBALS["STORED_REPS"][$id]["EMPTY_CREATED"]))
		return;
	list($typ, $newId) = $GLOBALS["STORED_REPS"][$id]["EMPTY_CREATED"];
	unset($GLOBALS["STORED_REPS"][$id]["EMPTY_CREATED"]);
	BtHookAfterWarn(BtHookBefore("new", $typ), $newId);
}

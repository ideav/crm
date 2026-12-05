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
			if(isset($new_id_needed[$key."_".$value["new_id"][$n]]))	# Save the new ID in case some Reqs need to know it
				$new_id_needed[$key."_".$value["new_id"][$n]] = Insert($value["up"][$n], $ord++, $value["t"][$n], $v, "INSERT new rec, get ID");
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
}

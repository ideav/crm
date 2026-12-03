#!/usr/bin/env bash
# Сводит раунды в ячейки: медиана и разброс (min/max) по раундам.
# Использование: aggregate.sh <раунды.csv> > <ячейки.csv>
# Ячейка = (cfg, unit, group, sel, mode, state, clients). Колонки раундов — как в HDR run.sh.
awk -F, '
function med(arr, n,   i, j, t, k) {
  for (i = 2; i <= n; i++) { t = arr[i]; j = i - 1; while (j >= 1 && arr[j] > t) { arr[j+1] = arr[j]; j-- } arr[j+1] = t }
  return (n % 2) ? arr[(n+1)/2] : (arr[n/2] + arr[n/2+1]) / 2
}
NR == 1 { next }
{
  key = $1 "," $2 "," $3 "," $4 "," $5 "," $6 "," $7
  if (!(key in cnt)) { order[++nk] = key }
  c = ++cnt[key]
  rc[key] += $16 + 0
  nn[key] += $9
  tps[key, c] = $10; p50[key, c] = $12; p95[key, c] = $13; p99[key, c] = $14; mean[key, c] = $11
  if ($15 + 0 > mx[key]) mx[key] = $15 + 0
}
END {
  print "cfg,unit,group,sel,mode,state,clients,rounds,n_total,tps_median,mean_ms_median,p50_ms_median,p50_ms_min,p50_ms_max,p95_ms_median,p95_ms_min,p95_ms_max,p99_ms_median,max_ms,rc_nonzero"
  for (i = 1; i <= nk; i++) {
    key = order[i]; n = cnt[key]
    for (j = 1; j <= n; j++) { a[j] = tps[key, j]; b[j] = mean[key, j]; c50[j] = p50[key, j]; d95[j] = p95[key, j]; e99[j] = p99[key, j] }
    mt = med(a, n); mm = med(b, n)
    # min/max до сортировки в med() уже недоступны — пересчитываем по исходным
    lo50 = 1e18; hi50 = -1; lo95 = 1e18; hi95 = -1
    for (j = 1; j <= n; j++) {
      v = p50[key, j] + 0; if (v < lo50) lo50 = v; if (v > hi50) hi50 = v
      v = p95[key, j] + 0; if (v < lo95) lo95 = v; if (v > hi95) hi95 = v
    }
    m50 = med(c50, n); m95 = med(d95, n); m99 = med(e99, n)
    printf "%s,%d,%d,%s,%s,%.3f,%.3f,%.3f,%.3f,%.3f,%.3f,%.3f,%.3f,%s\n", key, n, nn[key], mt, mm, m50, lo50, hi50, m95, lo95, hi95, m99, mx[key], (rc[key] > 0 ? rc[key] : 0)
  }
}' "$1"

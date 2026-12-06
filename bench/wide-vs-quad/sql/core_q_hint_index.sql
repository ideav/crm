-- Необязательный индекс ядра (services/index-hint.ts, коммит ядра 3eece538): создаётся по подсказке.
-- Вариант замеров «q с индексом (up, t, id)».
CREATE INDEX IF NOT EXISTS "tx_q_up_t_id_idx" ON "tx".q (up, t, id);

-- v3.0.5：tgapi_unlocks 逻辑删除 —— 解锁台账保留全部历史（消费/撤销不再物理删行）。
-- deleted_time 语义：NULL = 解锁有效；非 NULL = 已被消费（申请成功后需再次解锁）或管理员撤销的时间。
-- 注意：SQLite 无 ADD COLUMN IF NOT EXISTS，本文件照写裸 ALTER；
-- D1 侧幂等由部署工作流 d1-upgrade-filter.mjs 过滤（远端已有该列则剔除），
-- 本地 SQLite 侧由应用层 ensureAppSchema 列探测兜底。
ALTER TABLE "tgapi_unlocks" ADD COLUMN "deleted_time" DATETIME;

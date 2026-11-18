-- name: ListAuditLog :many
-- 审计列表（audit.read）。按 created_at 倒序：审计是「最近发生了什么」，不是字典。
-- 列表不带 before/after 快照——那两列可能很大，50 行会把响应撑成几 MB。
SELECT id, actor_type, actor_id, actor_role, action, entity_type, entity_id, reason, created_at
FROM audit_log
WHERE (sqlc.arg(action)::text = '' OR action = sqlc.arg(action)::text)
  AND (sqlc.arg(entity_type)::text = '' OR entity_type = sqlc.arg(entity_type)::text)
ORDER BY created_at DESC, id DESC
LIMIT sqlc.arg(row_limit) OFFSET sqlc.arg(row_offset);

-- name: CountAuditLog :one
-- 与 ListAuditLog 的 WHERE 逐字一致，否则「共 N 条」与翻页对不上。
SELECT count(*)
FROM audit_log
WHERE (sqlc.arg(action)::text = '' OR action = sqlc.arg(action)::text)
  AND (sqlc.arg(entity_type)::text = '' OR entity_type = sqlc.arg(entity_type)::text);

-- name: GetAuditLog :one
-- 主键是 (id, created_at)：分区键必须在主键里，所以按 id 取时取最新一条。
SELECT id, actor_type, actor_id, actor_role, action, entity_type, entity_id,
       before, after, reason, created_at
FROM audit_log
WHERE id = sqlc.arg(id)
ORDER BY created_at DESC
LIMIT 1;

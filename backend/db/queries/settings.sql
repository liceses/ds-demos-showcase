-- name: GetSiteSettingNumber :one
-- 读一个 number 类型的站点参数：有覆盖读覆盖，没有读注册表里的默认值。
--
-- 返回 text 而不是 numeric：调用方要的是「30」这样的整数天，而 numeric
-- 扫进 Go 会经过 pgtype.Numeric，多一层转换还得处理 NaN。这里统一在 Go 里解析。
--
-- 缺键直接 ErrNoRows（不返回 0）：键名拼错的后果是「恢复窗口变成 0 天」，
-- 那会让每一次删除都立刻不可恢复——必须在开发期就炸，不能静默退化。
SELECT COALESCE(s.value, k.default_value)::text AS raw
FROM setting_keys k
LEFT JOIN site_settings s ON s.key = k.key
WHERE k.key = @key::text
  AND k.scope = 'site'
  AND k.value_type = 'number'
  AND k.is_active;
-- name: ListUserPreferences :many
-- 用户级注册项 + 用户自己的值：没存过值行时用注册表默认值（不预置、不回填）。
-- 这条 LEFT JOIN 的 ON 条件是 account_id，不是 WHERE —— 放进 WHERE 会把默认值行整条过滤掉。
SELECT k.key, k.value_type, k.description,
       COALESCE(p.value, k.default_value)::jsonb AS value
FROM setting_keys k
LEFT JOIN user_preferences p
       ON p.account_id = sqlc.arg(account_id) AND p.key = k.key
WHERE k.scope = 'user' AND k.is_active
ORDER BY k.key;

-- name: GetUserSettingKey :one
-- 写之前先确认「这个键存在且是用户级」：键名拼错时要 400，而不是写进去一个孤儿值。
SELECT key, value_type
FROM setting_keys
WHERE key = sqlc.arg(key) AND scope = 'user' AND is_active;

-- name: UpsertUserPreference :exec
-- 值行的 value_type 从注册表来，不从请求来：客户端不能借这个端点改类型。
INSERT INTO user_preferences (account_id, key, value_type, value)
VALUES (sqlc.arg(account_id), sqlc.arg(key), sqlc.arg(value_type), sqlc.arg(value)::jsonb)
ON CONFLICT (account_id, key) DO UPDATE
SET value = EXCLUDED.value,
    value_type = EXCLUDED.value_type,
    updated_at = now();
-- name: ListSiteSettings :many
-- 站点参数：注册表 + 已存值，缺行时用注册表默认值（不预置、不回填）。
-- LEFT JOIN 的 ON 条件带 scope='site'，与复合外键同一口径。
SELECT k.key, k.value_type, k.description,
       COALESCE(s.value, k.default_value)::jsonb AS value
FROM setting_keys k
LEFT JOIN site_settings s ON s.key = k.key AND s.scope = 'site'
WHERE k.scope = 'site' AND k.is_active
ORDER BY k.key;

-- name: GetSiteSettingKeyByKey :one
-- 写之前确认「这个键存在且是 site 级」，并带回说明与类型。
SELECT key, value_type, description
FROM setting_keys
WHERE key = sqlc.arg(key) AND scope = 'site' AND is_active;

-- name: GetSiteSettingByKey :one
-- 只读**已存**的值行：ErrNoRows 表示「还没改过，用默认值」，不是「没有这个参数」。
SELECT id, value_type, value
FROM site_settings
WHERE key = sqlc.arg(key);

-- name: UpsertSiteSetting :one
-- value_type 从注册表来，不从请求来：客户端不能借这个端点改类型。
INSERT INTO site_settings (key, scope, value_type, value, updated_by)
VALUES (sqlc.arg(key), 'site', sqlc.arg(value_type), sqlc.arg(value)::jsonb, sqlc.arg(updated_by))
ON CONFLICT (key) DO UPDATE
SET value = EXCLUDED.value,
    value_type = EXCLUDED.value_type,
    updated_at = now(),
    updated_by = EXCLUDED.updated_by
RETURNING id, value_type, value;

-- name: InsertEntityAuditLog :exec
-- 通用实体审计：entity_type 由调用方给（account / setting / …），actor 三列必须从会话取。
INSERT INTO audit_log (actor_type, actor_id, actor_role, action,
                       entity_type, entity_id, before, after, reason)
VALUES ('user', sqlc.arg(actor_id), sqlc.arg(actor_role), sqlc.arg(action)::text,
        sqlc.arg(entity_type)::text, sqlc.arg(entity_id),
        sqlc.arg(before)::jsonb, sqlc.arg(after)::jsonb, sqlc.arg(reason)::text);

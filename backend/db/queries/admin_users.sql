-- name: ListAdminUsers :many
-- 管理端账号列表（user.read）。三张表都是 LEFT JOIN：账号在、资料或主邮箱缺，
-- 仍然要出现在列表里——「这个人存在但看不见」比「看得见但没邮箱」更难查。
--
-- q 是小写匹配，调用方负责转义 LIKE 通配符（与作品搜索同一套 likeEscaper）。
SELECT a.sub,
       COALESCE(p.username, '')::text AS username,
       COALESCE(p.display_name, '')::text AS display_name,
       e.email,
       a.role,
       a.status,
       a.level,
       a.created_at
FROM accounts a
LEFT JOIN users u ON u.sub = a.sub
LEFT JOIN profiles p ON p.account_id = a.id
LEFT JOIN account_emails e ON e.account_id = a.id AND e.is_primary
WHERE (sqlc.arg(q)::text = ''
       OR lower(COALESCE(p.username, '')) LIKE sqlc.arg(q)::text
       OR lower(COALESCE(p.display_name, '')) LIKE sqlc.arg(q)::text
       OR lower(COALESCE(e.email, '')) LIKE sqlc.arg(q)::text)
  AND (sqlc.arg(status)::text = '' OR a.status = sqlc.arg(status)::text)
  AND (sqlc.arg(role)::text = '' OR a.role = sqlc.arg(role)::text)
ORDER BY a.created_at DESC, a.id DESC
LIMIT sqlc.arg(row_limit) OFFSET sqlc.arg(row_offset);

-- name: CountAdminUsers :one
-- 与 ListAdminUsers 的 WHERE 逐字一致，否则「共 N 个」与翻页对不上。
SELECT count(*)
FROM accounts a
LEFT JOIN users u ON u.sub = a.sub
LEFT JOIN profiles p ON p.account_id = a.id
LEFT JOIN account_emails e ON e.account_id = a.id AND e.is_primary
WHERE (sqlc.arg(q)::text = ''
       OR lower(COALESCE(p.username, '')) LIKE sqlc.arg(q)::text
       OR lower(COALESCE(p.display_name, '')) LIKE sqlc.arg(q)::text
       OR lower(COALESCE(e.email, '')) LIKE sqlc.arg(q)::text)
  AND (sqlc.arg(status)::text = '' OR a.status = sqlc.arg(status)::text)
  AND (sqlc.arg(role)::text = '' OR a.role = sqlc.arg(role)::text);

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
-- name: GetAdminUserBySub :one
-- 与列表同一套 LEFT JOIN：改完要把同一种形状回给调用方。
SELECT a.id, a.sub,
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
WHERE a.sub = sqlc.arg(sub);

-- name: UpdateAccountStatusByID :exec
-- previous_status 只在「当前受限」时有值（见 ck_accounts_previous_status）：suspended 必须是从 active
-- 来的；banned 的 previous 必须是 active 或 suspended，**不能为空**——封禁要记下封之前是什么状态，
-- 解封才知道回到哪。状态机由调用方先判，这里只负责写入。
UPDATE accounts
SET status = sqlc.arg(status)::text,
    previous_status = CASE
        WHEN sqlc.arg(status)::text = 'suspended' THEN 'active'::text
        WHEN sqlc.arg(status)::text = 'banned' THEN
            CASE WHEN status = 'suspended' THEN 'suspended'::text ELSE 'active'::text END
        ELSE NULL
    END,
    updated_at = now()
WHERE id = sqlc.arg(id) AND status <> 'deleted';

-- name: RevokeAccountSessions :exec
-- 封禁/暂停时吊销全部会话：封禁不生效到已经登着的画面上，等于没封。
UPDATE web_sessions
SET revoked_at = now()
WHERE account_sub = sqlc.arg(sub) AND revoked_at IS NULL;

-- name: CountActiveAdmins :one
-- 「不能撤掉最后一个管理员」的判据：还在 active 的 admin 数量。
SELECT count(*)
FROM accounts
WHERE role = 'admin' AND status = 'active';

-- name: InsertAccountAuditLog :exec
-- 与 InsertAuditLog 同构，只是 entity_type 固定为 account：账号动作不能挂到 demo 上。
INSERT INTO audit_log (actor_type, actor_id, actor_role, action,
                       entity_type, entity_id, before, after, reason)
VALUES ('user', sqlc.arg(actor_id), sqlc.arg(actor_role), sqlc.arg(action)::text,
        'account', sqlc.arg(entity_id), sqlc.arg(before)::jsonb, sqlc.arg(after)::jsonb, sqlc.arg(reason)::text);

-- name: ListMyNotifications :many
-- 收件箱：按时间倒序。未读优先不在这里排——「最新」比「未读」更符合收件箱的心智，
-- 未读靠 unreadCount 与页面样式区分。
SELECT id, kind, title, body, link_url, read_at, created_at
FROM notifications
WHERE account_id = sqlc.arg(account_id)
ORDER BY created_at DESC, id DESC
LIMIT sqlc.arg(row_limit) OFFSET sqlc.arg(row_offset);

-- name: CountMyNotifications :one
-- 一条查询同时给「全部」与「未读」：分成两次查会在两次之间出现不一致。
SELECT count(*)::bigint AS total,
       count(*) FILTER (WHERE read_at IS NULL)::bigint AS unread
FROM notifications
WHERE account_id = sqlc.arg(account_id);

-- name: MarkNotificationRead :execrows
UPDATE notifications
SET read_at = now()
WHERE id = sqlc.arg(id) AND account_id = sqlc.arg(account_id) AND read_at IS NULL;

-- name: MarkNotificationUnread :execrows
UPDATE notifications
SET read_at = NULL
WHERE id = sqlc.arg(id) AND account_id = sqlc.arg(account_id) AND read_at IS NOT NULL;

-- name: MarkAllNotificationsRead :execrows
UPDATE notifications
SET read_at = now()
WHERE account_id = sqlc.arg(account_id) AND read_at IS NULL;

-- name: CountMyNotificationByID :one
-- 用来区分「已经是目标状态」与「不是你的 / 不存在」：execrows = 0 时两种意思都有。
SELECT count(*) FROM notifications
WHERE id = sqlc.arg(id) AND account_id = sqlc.arg(account_id);

-- name: ListPublishedAnnouncements :many
-- 公开公告：只出 published，按发布时间倒序，最多 20 条。
SELECT id, title, body, status, published_at, created_at, updated_at
FROM announcements
WHERE status = 'published'
ORDER BY published_at DESC, id DESC
LIMIT 20;

-- name: ListAdminAnnouncements :many
-- 管理端：全部状态，可按状态筛。
SELECT id, title, body, status, published_at, created_at, updated_at
FROM announcements
WHERE (sqlc.arg(status)::text = '' OR status = sqlc.arg(status)::text)
ORDER BY created_at DESC, id DESC
LIMIT sqlc.arg(row_limit) OFFSET sqlc.arg(row_offset);

-- name: CountAdminAnnouncements :one
SELECT count(*)
FROM announcements
WHERE (sqlc.arg(status)::text = '' OR status = sqlc.arg(status)::text);

-- name: CreateAnnouncement :one
INSERT INTO announcements (title, body, created_by)
VALUES (sqlc.arg(title), sqlc.arg(body), sqlc.arg(created_by))
RETURNING id;

-- name: GetAnnouncement :one
SELECT id, title, body, status, published_at, created_at, updated_at
FROM announcements
WHERE id = sqlc.arg(id);

-- name: UpdateAnnouncement :exec
-- published_at 由调用方算好一起写：库上的 CHECK 要求「非 draft 必有发布时间」。
UPDATE announcements
SET title = sqlc.arg(title)::text,
    body = sqlc.arg(body)::text,
    status = sqlc.arg(status)::text,
    published_at = sqlc.arg(published_at),
    updated_at = now()
WHERE id = sqlc.arg(id);

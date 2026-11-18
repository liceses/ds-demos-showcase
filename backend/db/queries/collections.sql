-- name: ListMyCollections :many
-- 自己的收藏夹（含默认夹），带条目数。默认夹排最前：它是「第一次收藏」的落点。
SELECT c.id, c.name, c.description, c.is_public, c.is_default, c.created_at, c.updated_at,
       (SELECT count(*) FROM collection_items ci WHERE ci.collection_id = c.id)::bigint AS item_count
FROM collections c
WHERE c.account_id = sqlc.arg(account_id)
ORDER BY c.is_default DESC, c.updated_at DESC, c.id DESC;

-- name: CreateCollection :one
INSERT INTO collections (account_id, name, description, is_public)
VALUES (sqlc.arg(account_id), sqlc.arg(name), sqlc.arg(description), sqlc.arg(is_public))
RETURNING id;

-- name: GetMyCollection :one
-- 带 account_id：别人的夹子在这里就是「不存在」，调用方不必再判一次归属。
SELECT c.id, c.name, c.description, c.is_public, c.is_default, c.created_at, c.updated_at,
       (SELECT count(*) FROM collection_items ci WHERE ci.collection_id = c.id)::bigint AS item_count
FROM collections c
WHERE c.id = sqlc.arg(id) AND c.account_id = sqlc.arg(account_id);

-- name: UpdateCollection :exec
UPDATE collections
SET name = sqlc.arg(name),
    description = sqlc.arg(description),
    is_public = sqlc.arg(is_public),
    updated_at = now()
WHERE id = sqlc.arg(id) AND account_id = sqlc.arg(account_id);

-- name: DeleteCollection :execrows
DELETE FROM collections
WHERE id = sqlc.arg(id) AND account_id = sqlc.arg(account_id);

-- name: ListCollectionItems :many
-- 不按作品可见性过滤：收藏是用户自己放的，作品下架后条目还在——详情页据此提示
-- 「这件作品已下架」，而不是让它凭空消失。
SELECT d.slug, d.title, d.cover_url, ci.created_at
FROM collection_items ci
JOIN demos d ON d.id = ci.demo_id
WHERE ci.collection_id = sqlc.arg(collection_id)
ORDER BY ci.created_at DESC, d.slug;

-- name: AddCollectionItem :execrows
-- 幂等：已经在里面时 ON CONFLICT 不插行，execrows 返回 0。
INSERT INTO collection_items (collection_id, demo_id)
SELECT sqlc.arg(collection_id), d.id
FROM demos d
WHERE d.slug = sqlc.arg(slug)
ON CONFLICT DO NOTHING;

-- name: RemoveCollectionItem :execrows
DELETE FROM collection_items ci
USING demos d
WHERE ci.collection_id = sqlc.arg(collection_id)
  AND ci.demo_id = d.id
  AND d.slug = sqlc.arg(slug);
-- name: DemoExistsBySlug :one
SELECT EXISTS (SELECT 1 FROM demos WHERE slug = sqlc.arg(slug))::bool AS exists;

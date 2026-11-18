-- name: ListFeaturedDemos :many
-- 精选池：只认上架渠道。判据问 demo_listed_channels（0019 的唯一定义处），
-- 不在这里再手写一份上列表判据。
SELECT d.slug, d.title, c.channel, c.featured_order, c.curated_by
FROM demo_channels c
JOIN demo_listed_channels lc ON lc.demo_id = c.demo_id AND lc.channel = c.channel
JOIN demos d ON d.id = c.demo_id
WHERE c.featured
ORDER BY c.featured_order NULLS LAST, d.slug;

-- name: GetListedChannelForSlug :one
-- 精选的落点是「这件作品的上架渠道」。没有上架渠道就没有精选位——这不是错误配置，
-- 是「还没发布」。
SELECT c.id, c.demo_id, c.channel, c.featured, c.featured_order, d.title
FROM demo_channels c
JOIN demo_listed_channels lc ON lc.demo_id = c.demo_id AND lc.channel = c.channel
JOIN demos d ON d.id = c.demo_id
WHERE d.slug = sqlc.arg(slug)
ORDER BY c.channel
LIMIT 1;

-- name: MaxFeaturedOrder :one
SELECT COALESCE(max(featured_order), 0)::int AS max_order
FROM demo_channels
WHERE featured;

-- name: SetChannelFeatured :exec
UPDATE demo_channels
SET featured = sqlc.arg(featured),
    featured_order = sqlc.arg(featured_order),
    curated_by = sqlc.arg(curated_by),
    updated_at = now()
WHERE id = sqlc.arg(id);

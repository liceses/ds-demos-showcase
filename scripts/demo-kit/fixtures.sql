-- demo-kit / fixtures.sql —— 验收用的模型夹具 + 三件已发布作品
--
-- 覆盖这批改动需要的数据形状：#419 别名复合主键、#443 model_offerings 改名、
-- #446 合并链、#447 四条读路径、#449 版本表约束、#445-4d 端点上报。
--
-- 幂等：重复跑先清掉自己建的行（只碰 demo-* 前缀与 demo-shared-alias），不动别的东西。
--
-- 两个 psql 变量从 env.ps1 传进来（它们取决于 sample.html 的字节，不能写死）：
--   :'blob'      sample.html 的 sha256
--   :'manifest'  由 (path, blob) 算出的清单哈希

BEGIN;

-- ---------- 先清场（幂等：重复跑得到同样的库） ----------
-- 顺序有讲究：demos 上有个守卫触发器（trg_demos_guard，见 db/schema 的 30-demo.sql），
-- 只要作品还有 visibility='listed' 的渠道行，就不许把 published_revision_id 清空。
-- 所以先删渠道，再整行删作品 —— 版本、声明、清单、渠道都会跟着 CASCADE 走，
-- 不需要逐表 DELETE，也就不会撞到那条守卫。
DELETE FROM demo_channels WHERE demo_id IN (SELECT id FROM demos WHERE slug LIKE 'demo-%');
DELETE FROM demos WHERE slug LIKE 'demo-%';

DELETE FROM model_offerings WHERE authority = 'endpoint' AND provider_id IN (
    'https://api.demo.local/v1', 'https://api.deepseek.com/v1');
DELETE FROM model_aliases WHERE alias = 'demo-shared-alias';
DELETE FROM model_offerings WHERE model_id IN (SELECT id FROM models WHERE slug LIKE 'demo-%');
DELETE FROM model_checkpoints WHERE model_id IN (SELECT id FROM models WHERE slug LIKE 'demo-%');
UPDATE models SET merged_into_id = NULL WHERE slug LIKE 'demo-%';
DELETE FROM models WHERE slug LIKE 'demo-%';

-- ---------- 模型 ----------
-- 合并链 A -> B -> C（C 是终点）。A、B 都是 deprecated 且指着下一个。
INSERT INTO models (slug, name, vendor, status) VALUES
  ('demo-merge-c', '演示合并链 C（终点）', '演示厂商', 'active');
INSERT INTO models (slug, name, vendor, status, merged_into_id) VALUES
  ('demo-merge-b', '演示合并链 B', '演示厂商', 'deprecated',
     (SELECT id FROM models WHERE slug = 'demo-merge-c'));
INSERT INTO models (slug, name, vendor, status, merged_into_id) VALUES
  ('demo-merge-a', '演示合并链 A', '演示厂商', 'deprecated',
     (SELECT id FROM models WHERE slug = 'demo-merge-b'));

-- 同一个别名挂两个模型：#419 的复合主键允许；解析时取 id 较小的那个（#417 的稳定取小）
INSERT INTO models (slug, name, vendor, status) VALUES
  ('demo-alias-low', '演示别名低', '演示厂商', 'active'),
  ('demo-alias-high', '演示别名高', '演示厂商', 'active');
INSERT INTO model_aliases (alias, model_id) VALUES
  ('demo-shared-alias', (SELECT id FROM models WHERE slug = 'demo-alias-low')),
  ('demo-shared-alias', (SELECT id FROM models WHERE slug = 'demo-alias-high'));

-- 带两个版本的模型
INSERT INTO models (slug, name, vendor, status) VALUES
  ('demo-version-model', '演示版本模型', '演示厂商', 'active');
INSERT INTO model_checkpoints (model_id, label, released_on, notes) VALUES
  ((SELECT id FROM models WHERE slug = 'demo-version-model'), '1017', '2025-10-17', '演示用：2025-10-17 那一版'),
  ((SELECT id FROM models WHERE slug = 'demo-version-model'), '1103', '2025-11-03', '演示用：2025-11-03 那一版');

-- deepseek-v4-flash 的 1017 那一版：三件演示作品里有两处要引用它。
-- 种子只建模型不建版本，所以这里补一条（幂等，已有的不动）。
INSERT INTO model_checkpoints (model_id, label, released_on, notes)
SELECT (SELECT id FROM models WHERE slug = 'deepseek-v4-flash'), '1017', '2025-10-17',
       '演示用：deepseek-v4-flash 的 2025-10-17 那一版'
ON CONFLICT (model_id, label) DO NOTHING;

-- 两行出处：目录侧（导入写的形状）与端点侧（#445-4d 写入方写的形状）
INSERT INTO model_offerings (authority, provider_id, provider_name, external_id, model_id, checkpoint_id, pinning, is_official) VALUES
  ('models.dev', 'deepseek', 'DeepSeek', 'deepseek-v4-flash',
     (SELECT id FROM models WHERE slug = 'demo-version-model'), NULL, 'unknown', true),
  ('endpoint', 'https://api.demo.local/v1', 'api.demo.local', 'demo-version-model',
     (SELECT id FROM models WHERE slug = 'demo-version-model'),
     (SELECT id FROM model_checkpoints WHERE model_id = (SELECT id FROM models WHERE slug = 'demo-version-model') AND label = '1017'),
     'exact', false);

-- ---------- 三件已发布作品 ----------
-- 作者是 accounts.sql 建的 demo-author（users.sub = 'demo-author-sub'）。
-- 没有作者就不写作品：详情页要读作者，缺了会渲染成「佚名」，那样验不出东西。
INSERT INTO demos (slug, title, description, author_id, moderation_state, lifecycle_state) VALUES
  ('demo-fee2d167', '演示：带版本的模型声明', '详情页的模型声明会显示「1017 版」，因为它挂了 checkpoint。',
     (SELECT id FROM users WHERE sub = 'demo-author-sub'), 'approved', 'published'),
  ('demo-699fe783', '演示：合并链的模型', '声明的是一个已经被合并掉的模型，解析会跟到链条尽头 demo-merge-c。',
     (SELECT id FROM users WHERE sub = 'demo-author-sub'), 'approved', 'published'),
  ('demo-8036f23b', '演示：别名声明', '声明用的是别名 demo-shared-alias，它同时挂在两个模型上，解析取 id 较小的那个。',
     (SELECT id FROM users WHERE sub = 'demo-author-sub'), 'approved', 'published');

-- 每个作品一个版本，内容就是同一个 sample.html（所以三行共用同一个 blob）
INSERT INTO demo_revisions (demo_id, rev_no, demo_type, title, entry_path, manifest_hash,
                            file_count, total_bytes, single_file, source, created_by)
SELECT d.id, 1, 'web', d.title, 'index.html', :'manifest',
       1, 645, 'html', 'upload', (SELECT id FROM users WHERE sub = 'demo-author-sub')
FROM demos d WHERE d.slug LIKE 'demo-%';

UPDATE demos d
SET current_revision_id = r.id, published_revision_id = r.id
FROM demo_revisions r
WHERE r.demo_id = d.id AND r.rev_no = 1 AND d.slug LIKE 'demo-%';

INSERT INTO demo_channels (demo_id, channel, visibility, lang, published_at)
SELECT d.id, 'deep', 'listed', 'zh', NULL::timestamptz
FROM demos d WHERE d.slug LIKE 'demo-%';

-- blob 行与版本文件行：预览与下载要读它们，磁盘上的字节由 env.ps1 放好
INSERT INTO blobs (sha256, size, mime, storage_key, backend)
VALUES (:'blob', 645, 'text/html', 'blobs/' || left(:'blob', 2) || '/' || :'blob', 'local')
ON CONFLICT (sha256) DO NOTHING;

INSERT INTO demo_revision_files (revision_id, path, blob_hash, size, mime)
SELECT r.id, 'index.html', :'blob', 645, 'text/html'
FROM demo_revisions r JOIN demos d ON d.id = r.demo_id
WHERE d.slug LIKE 'demo-%';

-- ---------- 模型声明（三件作品各挂一种形状） ----------
-- 1) 带版本：deepseek-v4-flash + checkpoint 1017
INSERT INTO demo_revision_models (revision_id, model_id, checkpoint_id, source)
SELECT r.id, (SELECT id FROM models WHERE slug = 'deepseek-v4-flash'),
       (SELECT id FROM model_checkpoints WHERE model_id = (SELECT id FROM models WHERE slug = 'deepseek-v4-flash') AND label = '1017'),
       'api'
FROM demo_revisions r JOIN demos d ON d.id = r.demo_id
WHERE d.slug = 'demo-fee2d167';

-- 2) 指向被合并掉的 A（读路径应当跟到 C）
INSERT INTO demo_revision_models (revision_id, model_id, source)
SELECT r.id, (SELECT id FROM models WHERE slug = 'demo-merge-a'), 'api'
FROM demo_revisions r JOIN demos d ON d.id = r.demo_id
WHERE d.slug = 'demo-699fe783';

-- 3) 别名 → 取小 id 的 demo-alias-low
INSERT INTO demo_revision_models (revision_id, model_id, source)
SELECT r.id, (SELECT id FROM models WHERE slug = 'demo-alias-low'), 'api'
FROM demo_revisions r JOIN demos d ON d.id = r.demo_id
WHERE d.slug = 'demo-8036f23b';

COMMIT;

SELECT id, slug, status, merged_into_id FROM models WHERE slug LIKE 'demo-%' ORDER BY id;
SELECT d.slug, d.current_revision_id, m.slug AS model, drm.checkpoint_id
FROM demos d
JOIN demo_revisions r ON r.id = d.current_revision_id
LEFT JOIN demo_revision_models drm ON drm.revision_id = r.id
LEFT JOIN models m ON m.id = drm.model_id
WHERE d.slug LIKE 'demo-%' ORDER BY d.id;

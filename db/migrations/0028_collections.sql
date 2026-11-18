-- 0028：收藏夹（COL-001 / COL-002）。
--
-- 两张表：collections 是「夹子」，collection_items 是「夹子里放了哪件作品」。
-- 为什么是两张而不是 demos 上挂一个 JSON 数组：一个作品可以进多个夹子，而
-- 「这个夹子里有什么」要能分页、能按加入时间去重——JSON 数组两件事都做不好。
--
-- 默认夹：is_default 每人最多一个（部分唯一索引）。**本期不自动创建**：
-- 加收藏的动作还没做，先建一个空默认夹只会让每个新用户的列表里多一行空夹子。
-- 建默认夹的时机是「第一次收藏」，那条路径落地时再写。
--
-- 级联：删账号删夹子、删夹子删条目、删作品删条目。收藏是「用户的整理」，
-- 不是审计：作品被删之后，条目留着只会指向一个打不开的地址。

CREATE TABLE collections (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id  bigint      NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    name        text        NOT NULL,
    description text        NOT NULL DEFAULT '',
    is_public   boolean     NOT NULL DEFAULT false,
    is_default  boolean     NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT ck_collections_name CHECK (length(name) BETWEEN 1 AND 40),
    CONSTRAINT ck_collections_description CHECK (length(description) <= 200),
    -- 同一个人不能有两个同名夹子：列表里两个「待看」没法分辨。
    CONSTRAINT uq_collections_name UNIQUE (account_id, name)
);

-- 每人最多一个默认夹。
CREATE UNIQUE INDEX uq_collections_default ON collections (account_id) WHERE is_default;

CREATE TABLE collection_items (
    collection_id bigint      NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
    demo_id       bigint      NOT NULL REFERENCES demos (id) ON DELETE CASCADE,
    created_at    timestamptz NOT NULL DEFAULT now(),

    PRIMARY KEY (collection_id, demo_id)
);

CREATE INDEX ix_collection_items_demo ON collection_items (demo_id);

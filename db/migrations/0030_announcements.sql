-- 0030：站点公告。
--
-- 公告是「运营发的一条消息」，只有三种状态：draft（还没发）、published（已发）、archived（撤下）。
-- 没有「删除」：发过的东西留在库里，「对外可见」由 status 决定——删掉之后
-- 「这条公告什么时候发过」就答不出来了。
--
-- published_at 与 status 同生共死：非 draft 必须有发布时间，draft 必须没有。
-- 这条约束让「已发但没有时间」这种半截状态写不进来。

CREATE TABLE announcements (
    id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title        text        NOT NULL,
    body         text        NOT NULL DEFAULT '',
    status       text        NOT NULL DEFAULT 'draft'
                             CHECK (status IN ('draft', 'published', 'archived')),
    published_at timestamptz,
    created_by   bigint      REFERENCES accounts (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT ck_announcements_title CHECK (length(title) BETWEEN 1 AND 120),
    CONSTRAINT ck_announcements_body CHECK (length(body) <= 5000),
    CONSTRAINT ck_announcements_published CHECK ((status = 'draft') = (published_at IS NULL))
);

CREATE INDEX ix_announcements_public ON announcements (published_at DESC)
    WHERE status = 'published';

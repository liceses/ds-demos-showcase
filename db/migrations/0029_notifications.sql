-- 0029：站内通知（NTF 系列的落点）。
--
-- 一张表就够：通知是「给某人的一条消息 + 已读时刻」，不需要分表和状态机。
-- kind 只收三种：system（系统维护/公告）、review（作品审核结果）、announcement（运营公告）。
-- **不收 reply / mention**：论坛不在本期范围内，加进来只会让取值域看起来能用而上游没人发。
--
-- 保留期：notify.retention_days（站点参数，用户在偏好里只能配得更短）是这条线的口径。
-- 清理作业还没写；在那之前本表的行不会自动消失——页面按时间倒序，旧行不影响使用。
-- 写清理时记得「已读的按 read_at、未读的按 created_at」：用户没看过的通知不该因为
-- 站点调小了保留期就消失（NTF-008 的边界）。

CREATE TABLE notifications (
    id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint      NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    kind       text        NOT NULL CHECK (kind IN ('system', 'review', 'announcement')),
    title      text        NOT NULL,
    body       text        NOT NULL DEFAULT '',
    link_url   text        NOT NULL DEFAULT '',
    read_at    timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT ck_notifications_title CHECK (length(title) BETWEEN 1 AND 120),
    CONSTRAINT ck_notifications_body CHECK (length(body) <= 2000),
    -- 站内链接只允许站内路径：通知是「点一下去哪」，不该成为外链的跳板。
    CONSTRAINT ck_notifications_link CHECK (link_url = '' OR (link_url LIKE '/%' AND length(link_url) <= 500))
);

CREATE INDEX ix_notifications_inbox ON notifications (account_id, created_at DESC, id DESC);
CREATE INDEX ix_notifications_unread ON notifications (account_id) WHERE read_at IS NULL;

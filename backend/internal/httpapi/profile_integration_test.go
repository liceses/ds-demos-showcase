package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 作者公开页的两半：抬头（GET /u/{username}）与作品（GET /demos?author=）。
//
// 两条一起测：抬头说「这个人还在」，列表说「他有什么」。只测其中一条，
// 另一条可以在下一次改动里悄悄失配（比如把 404 改成空资料页）。

// resetAuthors 清掉本组用的账号与作品。集成测试共用一个库，清理只按前缀做，
// 不碰别的用例造的数据。
func resetAuthors(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	ctx := context.Background()
	for _, sql := range []string{
		"DELETE FROM demos WHERE slug LIKE 'author-%'",
		"DELETE FROM accounts WHERE sub LIKE 'author-%'",
		"DELETE FROM users WHERE sub LIKE 'author-%'",
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatalf("清理作者夹具失败（%s）: %v", sql, err)
		}
	}
}

// mkAuthor 造一个带资料行的账号，返回 demos.author_id 要用的 users.id。
//
// 名字统一带 author- 前缀；调用前先 resetAuthors。
func mkAuthor(t *testing.T, pool *pgxpool.Pool, username, display, bio string) int64 {
	t.Helper()
	ctx := context.Background()
	sub := "author-" + username

	var accountID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO accounts (sub, status, role) VALUES ($1, 'active', 'user') RETURNING id",
		sub).Scan(&accountID); err != nil {
		t.Fatalf("建账号失败: %v", err)
	}
	var userID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO users (sub) VALUES ($1) RETURNING id", sub).Scan(&userID); err != nil {
		t.Fatalf("建用户投影失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO profiles (account_id, username, display_name, bio) VALUES ($1, $2, $3, $4)",
		accountID, username, display, bio); err != nil {
		t.Fatalf("建资料失败: %v", err)
	}
	return userID
}

// mkPublishedBy 造一件挂在某个作者名下、已发布且有 listed 渠道的作品。
func mkPublishedBy(t *testing.T, pool *pgxpool.Pool, slug string, authorID int64) {
	t.Helper()
	ctx := context.Background()
	var demoID int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO demos (slug, title, description, author_id, moderation_state, lifecycle_state)
		VALUES ($1, $2, '简介', $3, 'approved', 'published')
		RETURNING id`, slug, "标题 "+slug, authorID).Scan(&demoID); err != nil {
		t.Fatalf("建作品失败: %v", err)
	}
	var revID int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO demo_revisions (demo_id, rev_no, demo_type, source)
		VALUES ($1, 1, 'web', 'upload') RETURNING id`, demoID).Scan(&revID); err != nil {
		t.Fatalf("建版本失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"UPDATE demos SET current_revision_id = $1, published_revision_id = $1 WHERE id = $2",
		revID, demoID); err != nil {
		t.Fatalf("指向版本失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO demo_channels (demo_id, channel, visibility, lang)
		VALUES ($1, 'deep', 'listed', 'zh')`, demoID); err != nil {
		t.Fatalf("建渠道失败: %v", err)
	}
}

func profileCall(t *testing.T, h *Handler, path string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	return rec
}

func TestIntegrationPublicAuthorPage(t *testing.T) {
	h, _, pool := newSortHandler(t)
	resetAuthors(t, pool)
	alice := mkAuthor(t, pool, "author-alice", "Alice", "做一点小工具。")
	mkPublishedBy(t, pool, "author-alice-1", alice)

	rec := profileCall(t, h, "/api/v1/u/author-alice")
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var profile api.PublicProfile
	if err := json.Unmarshal(rec.Body.Bytes(), &profile); err != nil {
		t.Fatalf("解析资料失败: %v", err)
	}
	if profile.Username != "author-alice" || profile.DisplayName != "Alice" || profile.Bio != "做一点小工具。" {
		t.Fatalf("资料不对: %+v", profile)
	}
	if profile.AvatarUrl != nil {
		t.Fatalf("没上传过头像时 avatarUrl 应该是 null，实际 %q", *profile.AvatarUrl)
	}
	if profile.JoinedAt.IsZero() {
		t.Fatal("joinedAt 不该是零值")
	}

	// 公开资料只给公开字段：邮箱、角色、状态都不该出现在响应里。
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("解析原始字段失败: %v", err)
	}
	for _, forbidden := range []string{"email", "role", "status", "level"} {
		if _, ok := raw[forbidden]; ok {
			t.Fatalf("公开资料里混进了非公开字段 %q: %s", forbidden, rec.Body.String())
		}
	}

	// 大小写不同也该落到同一行（uq_profiles_username 是 lower(username)）。
	rec = profileCall(t, h, "/api/v1/u/AUTHOR-ALICE")
	if rec.Code != http.StatusOK {
		t.Fatalf("大小写不同应命中同一行，got %d", rec.Code)
	}
}

func TestIntegrationPublicAuthorPageNotFound(t *testing.T) {
	h, _, _ := newSortHandler(t)

	rec := profileCall(t, h, "/api/v1/u/author-nobody")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
}

func TestIntegrationPublicAuthorPageHidesClosedAccount(t *testing.T) {
	h, _, pool := newSortHandler(t)
	resetAuthors(t, pool)
	mkAuthor(t, pool, "author-gone", "Gone", "")
	// ck_accounts_closed_status：deleted 与 closed_at 必须同时成立（(status='deleted') = (closed_at IS NOT NULL)）。
	if _, err := pool.Exec(context.Background(),
		"UPDATE accounts SET status = 'deleted', closed_at = now() WHERE sub = 'author-author-gone'"); err != nil {
		t.Fatalf("注销账号失败: %v", err)
	}

	rec := profileCall(t, h, "/api/v1/u/author-gone")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("注销后的资料页应 404，got %d", rec.Code)
	}
}

func TestIntegrationListDemosByAuthor(t *testing.T) {
	h, _, pool := newSortHandler(t)
	resetAuthors(t, pool)
	alice := mkAuthor(t, pool, "author-alice", "Alice", "")
	mkPublishedBy(t, pool, "author-alice-1", alice)
	bob := mkAuthor(t, pool, "author-bob", "Bob", "")
	mkPublishedBy(t, pool, "author-bob-1", bob)

	rec := profileCall(t, h, "/api/v1/demos?author=author-alice")
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var list api.DemoList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析列表失败: %v", err)
	}
	if list.Total != 1 || len(list.Items) != 1 || list.Items[0].Slug != "author-alice-1" {
		t.Fatalf("作者筛选结果不对: total=%d items=%+v", list.Total, list.Items)
	}

	// 拼错的名字得到空列表而不是 404：筛选是查询。
	rec = profileCall(t, h, "/api/v1/demos?author=author-nobody")
	if rec.Code != http.StatusOK {
		t.Fatalf("未知作者应 200 空列表，got %d", rec.Code)
	}
	var empty api.DemoList
	if err := json.Unmarshal(rec.Body.Bytes(), &empty); err != nil {
		t.Fatalf("解析空列表失败: %v", err)
	}
	if empty.Total != 0 {
		t.Fatalf("未知作者应为 0 条，实际 %d", empty.Total)
	}
}

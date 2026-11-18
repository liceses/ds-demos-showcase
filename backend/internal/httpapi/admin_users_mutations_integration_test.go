package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 管理端改角色 / 改状态：自我保护、最后一个管理员、封禁吊销会话、审计。

func postAdminJSON(t *testing.T, h *Handler, path, body, cookie string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, r)
	return rec
}

func TestIntegrationAdminUserRoleChange(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-roles-aaaaaaaaaaaaaaaa"
	seedMe(t, pool, sid)
	aliceID := mkAuthor(t, pool, "it-roles-alice", "Alice", "")

	rec := postAdminJSON(t, h, "/api/v1/admin/users/author-it-roles-alice/role", `{"role":"moderator"}`, sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("改角色应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var updated api.AdminUser
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("解析改后账号失败: %v", err)
	}
	if updated.Role != "moderator" || updated.Username != "it-roles-alice" {
		t.Fatalf("改后角色不对: %+v", updated)
	}

	// 审计：entity_type=account、action=role_set、before/after 带角色。
	var audited int
	if err := pool.QueryRow(context.Background(),
		"SELECT count(*) FROM audit_log WHERE entity_type = 'account' AND entity_id = $1 AND action = 'role_set'",
		aliceID).Scan(&audited); err != nil {
		t.Fatalf("查审计失败: %v", err)
	}
	if audited < 1 {
		t.Fatal("改角色没有留下账号审计")
	}

	// 不能改自己。
	rec = postAdminJSON(t, h, "/api/v1/admin/users/ITSESSION0000000000000000AA/role", `{"role":"user"}`, sid)
	if rec.Code != http.StatusConflict {
		t.Fatalf("改自己应 409，got %d: %s", rec.Code, rec.Body.String())
	}

	// 不存在的角色 / 账号。
	rec = postAdminJSON(t, h, "/api/v1/admin/users/author-it-roles-alice/role", `{"role":"superuser"}`, sid)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("未知角色应 400，got %d", rec.Code)
	}
	rec = postAdminJSON(t, h, "/api/v1/admin/users/nope-nope/role", `{"role":"user"}`, sid)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("未知账号应 404，got %d", rec.Code)
	}
}

func TestIntegrationAdminUserStatusChange(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-status-aaaaaaaaaaaaaaa"
	seedMe(t, pool, sid)
	aliceID := mkAuthor(t, pool, "it-status-alice", "Alice", "")
	ctx := context.Background()

	// 给 alice 一个会话：封禁之后它必须被吊销。
	const aliceSession = "it-alice-session-00000000000000"
	if _, err := pool.Exec(ctx,
		"INSERT INTO web_sessions (id, account_sub, username, display_name, role, status, verified_at) VALUES ($1, $2, 'it-status-alice', 'Alice', 'user', 'active', now())",
		aliceSession, "author-it-status-alice"); err != nil {
		t.Fatalf("建 alice 会话失败: %v", err)
	}

	rec := postAdminJSON(t, h, "/api/v1/admin/users/author-it-status-alice/status", `{"status":"banned"}`, sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("封禁应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var banned api.AdminUser
	if err := json.Unmarshal(rec.Body.Bytes(), &banned); err != nil {
		t.Fatalf("解析改后账号失败: %v", err)
	}
	if banned.Status != "banned" {
		t.Fatalf("封禁后状态不对: %+v", banned)
	}

	var revokedAt *string
	if err := pool.QueryRow(ctx, "SELECT revoked_at::text FROM web_sessions WHERE id = $1", aliceSession).Scan(&revokedAt); err != nil {
		t.Fatalf("查会话失败: %v", err)
	}
	if revokedAt == nil {
		t.Fatal("封禁后该账号的会话必须被吊销")
	}

	// 审计也要有。
	var audited int
	if err := pool.QueryRow(ctx,
		"SELECT count(*) FROM audit_log WHERE entity_type = 'account' AND entity_id = $1 AND action = 'status_set'",
		aliceID).Scan(&audited); err != nil {
		t.Fatalf("查审计失败: %v", err)
	}
	if audited < 1 {
		t.Fatal("改状态没有留下账号审计")
	}

	// 解封回 active。
	rec = postAdminJSON(t, h, "/api/v1/admin/users/author-it-status-alice/status", `{"status":"active"}`, sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("解封应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var restored api.AdminUser
	if err := json.Unmarshal(rec.Body.Bytes(), &restored); err != nil {
		t.Fatalf("解析解封后账号失败: %v", err)
	}
	if restored.Status != "active" {
		t.Fatalf("解封后状态不对: %+v", restored)
	}

	// pending / deleted 不是管理端能设的。
	rec = postAdminJSON(t, h, "/api/v1/admin/users/author-it-status-alice/status", `{"status":"pending"}`, sid)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("pending 应 400，got %d", rec.Code)
	}

	// 不能封自己。
	rec = postAdminJSON(t, h, "/api/v1/admin/users/ITSESSION0000000000000000AA/status", `{"status":"banned"}`, sid)
	if rec.Code != http.StatusConflict {
		t.Fatalf("封自己应 409，got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestIntegrationAdminUserMutationsRequirePermission(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-status-bbbbbbbbbbbbbbb"
	seedMe(t, pool, sid)
	mkAuthor(t, pool, "it-perm-alice", "Alice", "")
	ctx := context.Background()

	// GetMeBySession 内连主邮箱：没有邮箱行的账号读不出会话，先补一行。
	if _, err := pool.Exec(ctx,
		"INSERT INTO account_emails (account_id, email, is_primary, verified_at) SELECT a.id, 'it-perm-alice@example.com', true, now() FROM accounts a WHERE a.sub = 'author-it-perm-alice'"); err != nil {
		t.Fatalf("建 alice 邮箱失败: %v", err)
	}

	// 用 alice 自己的会话调：她没有任何管理权限。
	const aliceSession = "it-alice-perm-session-0000000000"
	if _, err := pool.Exec(ctx,
		"INSERT INTO web_sessions (id, account_sub, username, display_name, role, status, verified_at) VALUES ($1, $2, 'it-perm-alice', 'Alice', 'user', 'active', now())",
		aliceSession, "author-it-perm-alice"); err != nil {
		t.Fatalf("建 alice 会话失败: %v", err)
	}

	rec := postAdminJSON(t, h, "/api/v1/admin/users/ITSESSION0000000000000000AA/role", `{"role":"user"}`, aliceSession)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("没有 user.role 应 403，got %d: %s", rec.Code, rec.Body.String())
	}
	rec = postAdminJSON(t, h, "/api/v1/admin/users/ITSESSION0000000000000000AA/status", `{"status":"banned"}`, aliceSession)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("没有 user.status 应 403，got %d: %s", rec.Code, rec.Body.String())
	}
}

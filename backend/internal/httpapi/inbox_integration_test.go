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

// 管理端收件箱：三个队列的规模 + 权限边界。

func inboxCall(t *testing.T, h *Handler, cookie string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/api/v1/admin/inbox", nil)
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, r)
	return rec
}

func TestIntegrationAdminInboxCounts(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-inbox-aaaaaaaaaaaaaaaa"
	seedMe(t, pool, sid)
	ctx := context.Background()

	if _, err := pool.Exec(ctx, "DELETE FROM reports WHERE reason LIKE 'it-inbox%'"); err != nil {
		t.Fatalf("清理举报失败: %v", err)
	}
	if _, err := pool.Exec(ctx, "DELETE FROM gc_queue WHERE object_key LIKE 'it-inbox%'"); err != nil {
		t.Fatalf("清理 GC 失败: %v", err)
	}

	// 先记基线：scratch 库里可能有别的用例留下的 reports / gc_queue 行。
	var baseReviews, baseReports, baseGc int64
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM demos WHERE moderation_state = 'pending' AND deleted_at IS NULL AND erased_at IS NULL").Scan(&baseReviews); err != nil {
		t.Fatalf("读待审基线失败: %v", err)
	}
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM reports WHERE status = 'open'").Scan(&baseReports); err != nil {
		t.Fatalf("读举报基线失败: %v", err)
	}
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM gc_queue").Scan(&baseGc); err != nil {
		t.Fatalf("读 GC 基线失败: %v", err)
	}

	// seedMe 已经把 demos 清空，这里放一条待审作品。
	if _, err := pool.Exec(ctx,
		"INSERT INTO demos (slug, title, moderation_state, lifecycle_state) VALUES ('it-inbox-pending', '待审作品', 'pending', 'draft')"); err != nil {
		t.Fatalf("建待审作品失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO reports (target_type, target_id, reason) VALUES ('demo', 1, 'it-inbox')"); err != nil {
		t.Fatalf("建举报失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO gc_queue (kind, object_key, entity_type, purge_after) VALUES ('demo_dir', 'it-inbox-key', 'demo', now() + interval '30 days')"); err != nil {
		t.Fatalf("建 GC 行失败: %v", err)
	}

	rec := inboxCall(t, h, sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("收件箱应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var summary api.InboxSummary
	if err := json.Unmarshal(rec.Body.Bytes(), &summary); err != nil {
		t.Fatalf("解析收件箱失败: %v", err)
	}
	if summary.PendingReviews != int(baseReviews)+1 || summary.OpenReports != int(baseReports)+1 || summary.PendingGc != int(baseGc)+1 {
		t.Fatalf("三个计数不对: got %+v，基线 reviews=%d reports=%d gc=%d", summary, baseReviews, baseReports, baseGc)
	}
	if summary.GeneratedAt.IsZero() {
		t.Fatal("generatedAt 不该是零值")
	}
}

func TestIntegrationAdminInboxRequiresPermission(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-inbox-bbbbbbbbbbbbbbbb"
	seedMe(t, pool, sid)

	// 把角色降成普通用户：三项权限都没有了。
	if _, err := pool.Exec(context.Background(),
		"UPDATE accounts SET role = 'user' WHERE sub = 'ITSESSION0000000000000000AA'"); err != nil {
		t.Fatalf("改角色失败: %v", err)
	}

	rec := inboxCall(t, h, sid)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("没有管理权限应 403，got %d: %s", rec.Code, rec.Body.String())
	}

	// 没有会话：401，且文案是「请先登录」。
	rec = inboxCall(t, h, "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "请先登录") {
		t.Fatalf("401 文案不对: %s", rec.Body.String())
	}
}

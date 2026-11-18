package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 审计列表与详情（audit.read）。

func auditCall(t *testing.T, h *Handler, path, cookie string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, path, nil)
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, r)
	return rec
}

func TestIntegrationAuditListAndDetail(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-audit-aaaaaaaaaaaaaaaaa"
	seedMe(t, pool, sid)
	ctx := context.Background()

	var auditID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO audit_log (actor_type, actor_id, actor_role, action, entity_type, entity_id, before, after, reason) "+
			"VALUES ('user', (SELECT id FROM accounts WHERE sub = 'ITSESSION0000000000000000AA'), 'admin', 'role_set', 'account', 424242, '{\"role\":\"user\"}'::jsonb, '{\"role\":\"moderator\"}'::jsonb, 'it-audit') RETURNING id").
		Scan(&auditID); err != nil {
		t.Fatalf("写审计夹具失败: %v", err)
	}

	rec := auditCall(t, h, "/api/v1/admin/audit?action=role_set&entityType=account&pageSize=100", sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("审计列表应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var list api.AuditList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析审计列表失败: %v", err)
	}
	var found *api.AuditEntry
	for i := range list.Items {
		if list.Items[i].Id == auditID {
			found = &list.Items[i]
		}
		// 筛选必须真的生效：每一行都得满足条件。
		if list.Items[i].Action != "role_set" || list.Items[i].EntityType != "account" {
			t.Fatalf("筛选没生效: %+v", list.Items[i])
		}
	}
	if found == nil {
		t.Fatalf("列表里找不到刚写的那条审计（id=%d）", auditID)
	}
	if found.ActorRole != "admin" || found.ActorId == nil || *found.ActorId == 0 {
		t.Fatalf("列表行字段不对: %+v", found)
	}

	rec = auditCall(t, h, "/api/v1/admin/audit/"+strconv.FormatInt(auditID, 10), sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("审计详情应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var detail api.AuditEntryDetail
	if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
		t.Fatalf("解析审计详情失败: %v", err)
	}
	before, ok := detail.Before.(map[string]any)
	if !ok || before["role"] != "user" {
		t.Fatalf("before 快照不对: %+v", detail.Before)
	}
	after, ok := detail.After.(map[string]any)
	if !ok || after["role"] != "moderator" {
		t.Fatalf("after 快照不对: %+v", detail.After)
	}

	// 不存在的 id：404。
	rec = auditCall(t, h, "/api/v1/admin/audit/999999999", sid)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("未知审计应 404，got %d", rec.Code)
	}
}

func TestIntegrationAuditRequiresPermission(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-audit-bbbbbbbbbbbbbbbbb"
	seedMe(t, pool, sid)

	if _, err := pool.Exec(context.Background(),
		"UPDATE accounts SET role = 'user' WHERE sub = 'ITSESSION0000000000000000AA'"); err != nil {
		t.Fatalf("改角色失败: %v", err)
	}

	rec := auditCall(t, h, "/api/v1/admin/audit", sid)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("没有 audit.read 应 403，got %d: %s", rec.Code, rec.Body.String())
	}
	rec = auditCall(t, h, "/api/v1/admin/audit", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "请先登录") {
		t.Fatalf("401 文案不对: %s", rec.Body.String())
	}
}

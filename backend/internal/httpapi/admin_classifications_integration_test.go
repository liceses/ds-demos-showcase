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

// 分类词表管理端：列出、筛选、改展示层字段。

func clsCall(t *testing.T, h *Handler, method, path, body, cookie string) *httptest.ResponseRecorder {
	t.Helper()
	var r *http.Request
	if body == "" {
		r = httptest.NewRequest(method, path, nil)
	} else {
		r = httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
	}
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, r)
	return rec
}

func mustJSON(t *testing.T, body map[string]any) string {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("拼请求体失败: %v", err)
	}
	return string(raw)
}

func TestIntegrationAdminClassificationsListAndUpdate(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-cls-aaaaaaaaaaaaaaaaaa"
	seedMe(t, pool, sid)
	ctx := context.Background()

	var clsID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO classifications (dimension, slug, label, description, sort) VALUES ('genre', 'it-cls-genre', '旧标签', '旧描述', 3) RETURNING id").
		Scan(&clsID); err != nil {
		t.Fatalf("建分类失败: %v", err)
	}

	rec := clsCall(t, h, http.MethodGet, "/api/v1/admin/classifications?dimension=genre&q=it-cls&pageSize=100", "", sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("列表应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var list api.AdminClassificationList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析分类列表失败: %v", err)
	}
	if list.Total != 1 || len(list.Items) != 1 || list.Items[0].Slug != "it-cls-genre" {
		t.Fatalf("筛选没生效: total=%d items=%+v", list.Total, list.Items)
	}
	if list.Items[0].Label != "旧标签" || list.Items[0].DemoCount != 0 {
		t.Fatalf("行字段不对: %+v", list.Items[0])
	}

	// 改 label / description / sort。
	path := "/api/v1/admin/classifications/" + strconv.FormatInt(clsID, 10)
	rec = clsCall(t, h, http.MethodPatch, path, mustJSON(t, map[string]any{"label": "新标签", "description": "新描述", "sort": 9}), sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("改分类应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var updated api.AdminClassification
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("解析改后分类失败: %v", err)
	}
	if updated.Label != "新标签" || updated.Description != "新描述" || updated.Sort != 9 {
		t.Fatalf("改后字段不对: %+v", updated)
	}

	// 审计：entity_type = classification、action = update。
	var audited int
	if err := pool.QueryRow(ctx,
		"SELECT count(*) FROM audit_log WHERE entity_type = 'classification' AND entity_id = $1 AND action = 'update'", clsID).Scan(&audited); err != nil {
		t.Fatalf("查审计失败: %v", err)
	}
	if audited < 1 {
		t.Fatal("改分类没有留下审计")
	}

	// 什么都不传：400。
	rec = clsCall(t, h, http.MethodPatch, path, "{}", sid)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("空 body 应 400，got %d", rec.Code)
	}
	// label 空：400。
	rec = clsCall(t, h, http.MethodPatch, path, mustJSON(t, map[string]any{"label": "   "}), sid)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("空 label 应 400，got %d", rec.Code)
	}
	// 不存在的 id：404。
	rec = clsCall(t, h, http.MethodPatch, "/api/v1/admin/classifications/999999999", mustJSON(t, map[string]any{"label": "x"}), sid)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("未知 id 应 404，got %d", rec.Code)
	}
	// 维度拼错：400。
	rec = clsCall(t, h, http.MethodGet, "/api/v1/admin/classifications?dimension=genres", "", sid)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("未知维度应 400，got %d", rec.Code)
	}

	// 收尾：删掉夹具。
	if _, err := pool.Exec(ctx, "DELETE FROM classifications WHERE id = $1", clsID); err != nil {
		t.Fatalf("清理分类失败: %v", err)
	}
}

func TestIntegrationAdminClassificationsRequirePermission(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-cls-bbbbbbbbbbbbbbbbbb"
	seedMe(t, pool, sid)

	if _, err := pool.Exec(context.Background(),
		"UPDATE accounts SET role = 'user' WHERE sub = 'ITSESSION0000000000000000AA'"); err != nil {
		t.Fatalf("改角色失败: %v", err)
	}

	rec := clsCall(t, h, http.MethodGet, "/api/v1/admin/classifications", "", sid)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("没有 classification.edit 应 403，got %d", rec.Code)
	}
	rec = clsCall(t, h, http.MethodGet, "/api/v1/admin/classifications", "", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，got %d", rec.Code)
	}
}

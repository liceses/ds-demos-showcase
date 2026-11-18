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

// 精选池：挂在上架渠道上、顺序、审计、权限。

func featuredCall(t *testing.T, h *Handler, method, path, body, cookie string) *httptest.ResponseRecorder {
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

func TestIntegrationFeaturedLifecycle(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-featured-aaaaaaaaaaaa"
	seedMe(t, pool, sid)
	mkBarePublished(t, pool, "it-feat-a")
	mkBarePublished(t, pool, "it-feat-b")

	// 进精选，不传顺序：排到末尾（1）。
	rec := featuredCall(t, h, http.MethodPatch, "/api/v1/admin/featured/it-feat-a", mustJSON(t, map[string]any{"featured": true}), sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("进精选应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var first api.FeaturedItem
	if err := json.Unmarshal(rec.Body.Bytes(), &first); err != nil {
		t.Fatalf("解析精选行失败: %v", err)
	}
	if first.FeaturedOrder == nil || *first.FeaturedOrder != 1 {
		t.Fatalf("默认顺序应为 1，got %+v", first.FeaturedOrder)
	}

	// 第二件：顺序 2。
	rec = featuredCall(t, h, http.MethodPatch, "/api/v1/admin/featured/it-feat-b", mustJSON(t, map[string]any{"featured": true}), sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("第二件进精选应 200，got %d", rec.Code)
	}
	var second api.FeaturedItem
	if err := json.Unmarshal(rec.Body.Bytes(), &second); err != nil {
		t.Fatalf("解析精选行失败: %v", err)
	}
	if second.FeaturedOrder == nil || *second.FeaturedOrder != 2 {
		t.Fatalf("第二件顺序应为 2，got %+v", second.FeaturedOrder)
	}

	// 列表按顺序两件。
	rec = featuredCall(t, h, http.MethodGet, "/api/v1/admin/featured", "", sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("精选列表应 200，got %d", rec.Code)
	}
	var list api.FeaturedList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析精选列表失败: %v", err)
	}
	if len(list.Items) != 2 || list.Items[0].Slug != "it-feat-a" || list.Items[1].Slug != "it-feat-b" {
		t.Fatalf("精选列表不对: %+v", list.Items)
	}

	// 改顺序：写 featured_order 审计。
	if rec := featuredCall(t, h, http.MethodPatch, "/api/v1/admin/featured/it-feat-a", mustJSON(t, map[string]any{"featured": true, "order": 5}), sid); rec.Code != http.StatusOK {
		t.Fatalf("改顺序应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var audited int
	if err := pool.QueryRow(context.Background(),
		"SELECT count(*) FROM audit_log WHERE entity_type = 'demo' AND action = 'featured_order'").Scan(&audited); err != nil {
		t.Fatalf("查审计失败: %v", err)
	}
	if audited < 1 {
		t.Fatal("改顺序没有留下 featured_order 审计")
	}

	// 移出精选：顺序清空。
	rec = featuredCall(t, h, http.MethodPatch, "/api/v1/admin/featured/it-feat-b", mustJSON(t, map[string]any{"featured": false}), sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("移出精选应 200，got %d", rec.Code)
	}
	var removed api.FeaturedItem
	if err := json.Unmarshal(rec.Body.Bytes(), &removed); err != nil {
		t.Fatalf("解析移出结果失败: %v", err)
	}
	if removed.FeaturedOrder != nil {
		t.Fatalf("移出后顺序应为 null，got %+v", removed.FeaturedOrder)
	}
}

func TestIntegrationFeaturedRejections(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-featured-bbbbbbbbbbbb"
	seedMe(t, pool, sid)

	// 未知作品：404。
	rec := featuredCall(t, h, http.MethodPatch, "/api/v1/admin/featured/nope-nope", mustJSON(t, map[string]any{"featured": true}), sid)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("未知作品应 404，got %d", rec.Code)
	}

	// 有作品但没有上架渠道：400。
	demoID := mkBarePublished(t, pool, "it-feat-unlisted")
	if _, err := pool.Exec(context.Background(),
		"UPDATE demo_channels SET visibility = 'unlisted' WHERE demo_id = $1", demoID); err != nil {
		t.Fatalf("改渠道可见性失败: %v", err)
	}
	rec = featuredCall(t, h, http.MethodPatch, "/api/v1/admin/featured/it-feat-unlisted", mustJSON(t, map[string]any{"featured": true}), sid)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("没有上架渠道应 400，got %d: %s", rec.Code, rec.Body.String())
	}

	// 顺序 0：400。
	rec = featuredCall(t, h, http.MethodPatch, "/api/v1/admin/featured/it-feat-unlisted", mustJSON(t, map[string]any{"featured": true, "order": 0}), sid)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("顺序 0 应 400，got %d", rec.Code)
	}
}

func TestIntegrationFeaturedRequiresPermission(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-featured-cccccccccccc"
	seedMe(t, pool, sid)
	mkBarePublished(t, pool, "it-feat-perm")

	if _, err := pool.Exec(context.Background(),
		"UPDATE accounts SET role = 'user' WHERE sub = 'ITSESSION0000000000000000AA'"); err != nil {
		t.Fatalf("改角色失败: %v", err)
	}
	if rec := featuredCall(t, h, http.MethodGet, "/api/v1/admin/featured", "", sid); rec.Code != http.StatusForbidden {
		t.Fatalf("没有 demo.featured 应 403，got %d", rec.Code)
	}
	if rec := featuredCall(t, h, http.MethodGet, "/api/v1/admin/featured", "", ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，got %d", rec.Code)
	}
}

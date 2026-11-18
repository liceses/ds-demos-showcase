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

// 收藏夹：CRUD、条目幂等、归属隔离、默认夹不可删。

func colCall(t *testing.T, h *Handler, method, path, body, cookie string) *httptest.ResponseRecorder {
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

func TestIntegrationCollectionsCRUD(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-col-aaaaaaaaaaaaaaaaaaa"
	seedMe(t, pool, sid)
	slug := "it-col-demo"
	mkBarePublished(t, pool, slug)

	// 新建。
	rec := colCall(t, h, http.MethodPost, "/api/v1/me/collections", mustJSON(t, map[string]any{"name": "待看", "isPublic": true}), sid)
	if rec.Code != http.StatusCreated {
		t.Fatalf("新建收藏夹应 201，got %d: %s", rec.Code, rec.Body.String())
	}
	var created api.Collection
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("解析新建收藏夹失败: %v", err)
	}
	if created.Name != "待看" || !created.IsPublic || created.ItemCount != 0 {
		t.Fatalf("新建字段不对: %+v", created)
	}

	// 同名：409。
	rec = colCall(t, h, http.MethodPost, "/api/v1/me/collections", mustJSON(t, map[string]any{"name": "待看"}), sid)
	if rec.Code != http.StatusConflict {
		t.Fatalf("同名应 409，got %d: %s", rec.Code, rec.Body.String())
	}

	// 列表里能看到它。
	rec = colCall(t, h, http.MethodGet, "/api/v1/me/collections", "", sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("列表应 200，got %d", rec.Code)
	}
	var list api.CollectionList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析收藏夹列表失败: %v", err)
	}
	if len(list.Items) != 1 || list.Items[0].Id != created.Id {
		t.Fatalf("列表不对: %+v", list.Items)
	}

	// 放进作品：幂等。
	itemPath := "/api/v1/me/collections/" + strconv.FormatInt(created.Id, 10) + "/items/" + slug
	for i := 0; i < 2; i++ {
		if rec := colCall(t, h, http.MethodPut, itemPath, "", sid); rec.Code != http.StatusNoContent {
			t.Fatalf("加入条目应 204（第 %d 次），got %d: %s", i+1, rec.Code, rec.Body.String())
		}
	}

	rec = colCall(t, h, http.MethodGet, "/api/v1/me/collections/"+strconv.FormatInt(created.Id, 10)+"/items", "", sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("条目列表应 200，got %d", rec.Code)
	}
	var items api.CollectionItemList
	if err := json.Unmarshal(rec.Body.Bytes(), &items); err != nil {
		t.Fatalf("解析条目失败: %v", err)
	}
	if len(items.Items) != 1 || items.Items[0].DemoSlug != slug {
		t.Fatalf("条目不对: %+v", items.Items)
	}

	// 不存在的作品：404。
	rec = colCall(t, h, http.MethodPut, "/api/v1/me/collections/"+strconv.FormatInt(created.Id, 10)+"/items/nope-nope", "", sid)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("未知作品应 404，got %d", rec.Code)
	}

	// 改名字与可见性。
	rec = colCall(t, h, http.MethodPatch, "/api/v1/me/collections/"+strconv.FormatInt(created.Id, 10), mustJSON(t, map[string]any{"name": "待看（改）", "isPublic": false}), sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("改收藏夹应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var updated api.Collection
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("解析改后收藏夹失败: %v", err)
	}
	if updated.Name != "待看（改）" || updated.IsPublic {
		t.Fatalf("改后字段不对: %+v", updated)
	}

	// 移除条目：幂等。
	for i := 0; i < 2; i++ {
		if rec := colCall(t, h, http.MethodDelete, itemPath, "", sid); rec.Code != http.StatusNoContent {
			t.Fatalf("移除条目应 204（第 %d 次），got %d", i+1, rec.Code)
		}
	}

	// 删除夹子。
	if rec := colCall(t, h, http.MethodDelete, "/api/v1/me/collections/"+strconv.FormatInt(created.Id, 10), "", sid); rec.Code != http.StatusNoContent {
		t.Fatalf("删除应 204，got %d: %s", rec.Code, rec.Body.String())
	}
	if rec := colCall(t, h, http.MethodPatch, "/api/v1/me/collections/"+strconv.FormatInt(created.Id, 10), mustJSON(t, map[string]any{"name": "x"}), sid); rec.Code != http.StatusNotFound {
		t.Fatalf("删后应 404，got %d", rec.Code)
	}
}

func TestIntegrationCollectionsDefaultAndIsolation(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-col-bbbbbbbbbbbbbbbbbbb"
	seedMe(t, pool, sid)
	ctx := context.Background()

	// 直接插一个默认夹：删除必须 409。
	var defaultID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO collections (account_id, name, is_default) SELECT id, '默认', true FROM accounts WHERE sub = 'ITSESSION0000000000000000AA' RETURNING id").Scan(&defaultID); err != nil {
		t.Fatalf("建默认夹失败: %v", err)
	}
	rec := colCall(t, h, http.MethodDelete, "/api/v1/me/collections/"+strconv.FormatInt(defaultID, 10), "", sid)
	if rec.Code != http.StatusConflict {
		t.Fatalf("删默认夹应 409，got %d: %s", rec.Code, rec.Body.String())
	}

	// 别人的夹子：404（不区分「不存在」与「不是你的」）。
	mkAuthor(t, pool, "it-col-other", "Other", "")
	var otherID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO collections (account_id, name) SELECT id, '别人的' FROM accounts WHERE sub = 'author-it-col-other' RETURNING id").Scan(&otherID); err != nil {
		t.Fatalf("建他人夹失败: %v", err)
	}
	rec = colCall(t, h, http.MethodPatch, "/api/v1/me/collections/"+strconv.FormatInt(otherID, 10), mustJSON(t, map[string]any{"name": "x"}), sid)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("改他人夹应 404，got %d", rec.Code)
	}
	rec = colCall(t, h, http.MethodGet, "/api/v1/me/collections/"+strconv.FormatInt(otherID, 10)+"/items", "", sid)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("读他人条目应 404，got %d", rec.Code)
	}

	// 未登录：401。
	rec = colCall(t, h, http.MethodGet, "/api/v1/me/collections", "", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "请先登录") {
		t.Fatalf("401 文案不对: %s", rec.Body.String())
	}
}

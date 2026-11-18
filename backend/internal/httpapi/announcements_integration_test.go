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

// 公告：草稿 → 发布 → 撤下 → 再发布；公开列表只出 published。

func annCall(t *testing.T, h *Handler, method, path, body, cookie string) *httptest.ResponseRecorder {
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

func TestIntegrationAnnouncementsLifecycle(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-ann-aaaaaaaaaaaaaaaaa"
	seedMe(t, pool, sid)
	// 公告不随 seedMe 清空：别的用例留下的已发布公告会让「草稿不该公开」误判。
	if _, err := pool.Exec(context.Background(), "DELETE FROM announcements"); err != nil {
		t.Fatalf("清理公告失败: %v", err)
	}

	// 新建草稿。
	rec := annCall(t, h, http.MethodPost, "/api/v1/admin/announcements", mustJSON(t, map[string]any{"title": "维护通知", "body": "今晚维护"}), sid)
	if rec.Code != http.StatusCreated {
		t.Fatalf("新建应 201，got %d: %s", rec.Code, rec.Body.String())
	}
	var created api.Announcement
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("解析新建公告失败: %v", err)
	}
	if created.Status != "draft" || created.PublishedAt != nil {
		t.Fatalf("新公告应为草稿且无发布时间: %+v", created)
	}

	// 草稿不出现在公开列表。
	if list := decodeAnnouncements(t, annCall(t, h, http.MethodGet, "/api/v1/announcements", "", "")); len(list.Items) != 0 {
		t.Fatalf("草稿不该公开: %+v", list.Items)
	}

	// 发布。
	path := "/api/v1/admin/announcements/" + strconv.FormatInt(created.Id, 10)
	rec = annCall(t, h, http.MethodPatch, path, mustJSON(t, map[string]any{"status": "published"}), sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("发布应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var published api.Announcement
	if err := json.Unmarshal(rec.Body.Bytes(), &published); err != nil {
		t.Fatalf("解析发布结果失败: %v", err)
	}
	if published.Status != "published" || published.PublishedAt == nil {
		t.Fatalf("发布后应有状态与时间: %+v", published)
	}

	// 公开列表能看到。
	list := decodeAnnouncements(t, annCall(t, h, http.MethodGet, "/api/v1/announcements", "", ""))
	if len(list.Items) != 1 || list.Items[0].Id != created.Id {
		t.Fatalf("公开列表不对: %+v", list.Items)
	}

	// 撤下。
	rec = annCall(t, h, http.MethodPatch, path, mustJSON(t, map[string]any{"status": "archived"}), sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("撤下应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	if list := decodeAnnouncements(t, annCall(t, h, http.MethodGet, "/api/v1/announcements", "", "")); len(list.Items) != 0 {
		t.Fatalf("撤下后不该公开: %+v", list.Items)
	}

	// 再发布（archived → published）。
	if rec := annCall(t, h, http.MethodPatch, path, mustJSON(t, map[string]any{"status": "published"}), sid); rec.Code != http.StatusOK {
		t.Fatalf("再发布应 200，got %d", rec.Code)
	}

	// 已发的退回草稿：400。
	rec = annCall(t, h, http.MethodPatch, path, mustJSON(t, map[string]any{"status": "draft"}), sid)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("published → draft 应 400，got %d: %s", rec.Code, rec.Body.String())
	}

	// 空 body：400。
	if rec := annCall(t, h, http.MethodPatch, path, "{}", sid); rec.Code != http.StatusBadRequest {
		t.Fatalf("空 body 应 400，got %d", rec.Code)
	}
	// 未知 id：404。
	if rec := annCall(t, h, http.MethodPatch, "/api/v1/admin/announcements/999999999", mustJSON(t, map[string]any{"title": "x"}), sid); rec.Code != http.StatusNotFound {
		t.Fatalf("未知 id 应 404，got %d", rec.Code)
	}
}

func TestIntegrationAnnouncementsRequirePermission(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-ann-bbbbbbbbbbbbbbbbbb"
	seedMe(t, pool, sid)

	if _, err := pool.Exec(context.Background(),
		"UPDATE accounts SET role = 'user' WHERE sub = 'ITSESSION0000000000000000AA'"); err != nil {
		t.Fatalf("改角色失败: %v", err)
	}
	if rec := annCall(t, h, http.MethodGet, "/api/v1/admin/announcements", "", sid); rec.Code != http.StatusForbidden {
		t.Fatalf("没有 setting.write 应 403，got %d", rec.Code)
	}
	if rec := annCall(t, h, http.MethodGet, "/api/v1/admin/announcements", "", ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，got %d", rec.Code)
	}
	// 公开列表不需要登录。
	if rec := annCall(t, h, http.MethodGet, "/api/v1/announcements", "", ""); rec.Code != http.StatusOK {
		t.Fatalf("公开列表应 200，got %d", rec.Code)
	}
}

func decodeAnnouncements(t *testing.T, rec *httptest.ResponseRecorder) api.AnnouncementList {
	t.Helper()
	var list api.AnnouncementList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析公告列表失败: %v（body=%s）", err, rec.Body.String())
	}
	return list
}

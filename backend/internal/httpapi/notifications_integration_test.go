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

// 站内通知：列表与未读数、标已读/未读、全部已读、归属隔离。

func notifCall(t *testing.T, h *Handler, method, path, body, cookie string) *httptest.ResponseRecorder {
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

func decodeNotifications(t *testing.T, rec *httptest.ResponseRecorder) api.NotificationList {
	t.Helper()
	var list api.NotificationList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析通知列表失败: %v（body=%s）", err, rec.Body.String())
	}
	return list
}

func TestIntegrationNotificationsListAndRead(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-notif-aaaaaaaaaaaaaaaa"
	seedMe(t, pool, sid)
	ctx := context.Background()

	var ids []int64
	for i, kind := range []string{"system", "review", "announcement"} {
		var id int64
		if err := pool.QueryRow(ctx,
			"INSERT INTO notifications (account_id, kind, title, body, link_url) SELECT id, $1, $2, '', '/demos' FROM accounts WHERE sub = 'ITSESSION0000000000000000AA' RETURNING id",
			kind, "通知 "+strconv.Itoa(i)).Scan(&id); err != nil {
			t.Fatalf("建通知失败: %v", err)
		}
		ids = append(ids, id)
	}
	// 第二条先标已读：未读应该是 2。
	if _, err := pool.Exec(ctx, "UPDATE notifications SET read_at = now() WHERE id = $1", ids[1]); err != nil {
		t.Fatalf("预置已读失败: %v", err)
	}

	rec := notifCall(t, h, http.MethodGet, "/api/v1/me/notifications", "", sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("列表应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	list := decodeNotifications(t, rec)
	if list.Total != 3 || list.UnreadCount != 2 || len(list.Items) != 3 {
		t.Fatalf("列表计数不对: total=%d unread=%d len=%d", list.Total, list.UnreadCount, len(list.Items))
	}
	// 倒序：最后插入的在前。
	if list.Items[0].Id != ids[2] {
		t.Fatalf("顺序不对: %+v", list.Items)
	}

	// 标已读：未读 1。
	rec = notifCall(t, h, http.MethodPatch, "/api/v1/me/notifications/"+strconv.FormatInt(ids[0], 10), mustJSON(t, map[string]any{"read": true}), sid)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("标已读应 204，got %d: %s", rec.Code, rec.Body.String())
	}
	if got := decodeNotifications(t, notifCall(t, h, http.MethodGet, "/api/v1/me/notifications", "", sid)); got.UnreadCount != 1 {
		t.Fatalf("标已读后未读应为 1，got %d", got.UnreadCount)
	}

	// 再标一次：幂等 204。
	if rec := notifCall(t, h, http.MethodPatch, "/api/v1/me/notifications/"+strconv.FormatInt(ids[0], 10), mustJSON(t, map[string]any{"read": true}), sid); rec.Code != http.StatusNoContent {
		t.Fatalf("重复标已读应 204，got %d", rec.Code)
	}

	// 标回未读。
	if rec := notifCall(t, h, http.MethodPatch, "/api/v1/me/notifications/"+strconv.FormatInt(ids[0], 10), mustJSON(t, map[string]any{"read": false}), sid); rec.Code != http.StatusNoContent {
		t.Fatalf("标未读应 204，got %d", rec.Code)
	}
	if got := decodeNotifications(t, notifCall(t, h, http.MethodGet, "/api/v1/me/notifications", "", sid)); got.UnreadCount != 2 {
		t.Fatalf("标未读后未读应为 2，got %d", got.UnreadCount)
	}

	// 全部标已读。
	if rec := notifCall(t, h, http.MethodPost, "/api/v1/me/notifications/read-all", "", sid); rec.Code != http.StatusNoContent {
		t.Fatalf("全部已读应 204，got %d", rec.Code)
	}
	if got := decodeNotifications(t, notifCall(t, h, http.MethodGet, "/api/v1/me/notifications", "", sid)); got.UnreadCount != 0 {
		t.Fatalf("全部已读后未读应为 0，got %d", got.UnreadCount)
	}
}

func TestIntegrationNotificationsIsolationAndAuth(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-notif-bbbbbbbbbbbbbbbbbb"
	seedMe(t, pool, sid)
	ctx := context.Background()

	// 别人的通知：404。
	mkAuthor(t, pool, "it-notif-other", "Other", "")
	var otherID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO notifications (account_id, kind, title) SELECT id, 'system', '别人的' FROM accounts WHERE sub = 'author-it-notif-other' RETURNING id").Scan(&otherID); err != nil {
		t.Fatalf("建他人通知失败: %v", err)
	}
	rec := notifCall(t, h, http.MethodPatch, "/api/v1/me/notifications/"+strconv.FormatInt(otherID, 10), mustJSON(t, map[string]any{"read": true}), sid)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("改他人通知应 404，got %d", rec.Code)
	}

	// 未登录：401。
	rec = notifCall(t, h, http.MethodGet, "/api/v1/me/notifications", "", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "请先登录") {
		t.Fatalf("401 文案不对: %s", rec.Body.String())
	}
}

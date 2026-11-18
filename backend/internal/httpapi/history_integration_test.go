package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 浏览历史（GET /me/history）与「关掉历史就不再记录」（SET-007）。

// mkBarePublished 造一件没有作者、已发布且有 listed 渠道的作品。
// 历史只关心可见性，作者是谁与这条用例无关。
func mkBarePublished(t *testing.T, pool *pgxpool.Pool, slug string) int64 {
	t.Helper()
	ctx := context.Background()
	var demoID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO demos (slug, title, description, moderation_state, lifecycle_state) "+
			"VALUES ($1, '标题', '简介', 'approved', 'published') RETURNING id",
		slug).Scan(&demoID); err != nil {
		t.Fatalf("建作品失败: %v", err)
	}
	var revID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO demo_revisions (demo_id, rev_no, demo_type, source) VALUES ($1, 1, 'web', 'upload') RETURNING id",
		demoID).Scan(&revID); err != nil {
		t.Fatalf("建版本失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"UPDATE demos SET current_revision_id = $1, published_revision_id = $1 WHERE id = $2",
		revID, demoID); err != nil {
		t.Fatalf("指向版本失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO demo_channels (demo_id, channel, visibility, lang) VALUES ($1, 'deep', 'listed', 'zh')",
		demoID); err != nil {
		t.Fatalf("建渠道失败: %v", err)
	}
	return demoID
}

func accountIDOf(t *testing.T, pool *pgxpool.Pool, sub string) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(),
		"SELECT id FROM accounts WHERE sub = $1", sub).Scan(&id); err != nil {
		t.Fatalf("查账号 id 失败: %v", err)
	}
	return id
}

func historyCall(t *testing.T, h *Handler, cookie string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/api/v1/me/history", nil)
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, r)
	return rec
}

func TestIntegrationHistoryAggregatesAndHidesInvisible(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-history-aaaaaaaaaaaa"
	seedMe(t, pool, sid)
	accountID := accountIDOf(t, pool, "ITSESSION0000000000000000AA")
	viewerKey := "user:" + strconv.FormatInt(accountID, 10)

	visible := mkBarePublished(t, pool, "it-history-visible")
	hidden := mkBarePublished(t, pool, "it-history-hidden")

	// 同一件作品看两次（不同日期/时间），历史里只该出现一次，时间取最近。
	if _, err := pool.Exec(context.Background(),
		"INSERT INTO demo_views (demo_id, viewer_key, viewed_on, created_at) VALUES "+
			"($1, $2, current_date - 2, now() - interval '2 days'), ($1, $2, current_date, now())",
		visible, viewerKey); err != nil {
		t.Fatalf("写浏览记录失败: %v", err)
	}
	if _, err := pool.Exec(context.Background(),
		"INSERT INTO demo_views (demo_id, viewer_key, viewed_on, created_at) VALUES ($1, $2, current_date, now())",
		hidden, viewerKey); err != nil {
		t.Fatalf("写浏览记录失败: %v", err)
	}
	// 把第二件下线：它应该从历史里消失，但 demo_views 行留着。
	if _, err := pool.Exec(context.Background(),
		"UPDATE demos SET lifecycle_state = 'archived' WHERE id = $1", hidden); err != nil {
		t.Fatalf("下架失败: %v", err)
	}

	rec := historyCall(t, h, sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("读取历史应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var list api.HistoryList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析历史失败: %v", err)
	}
	if list.Total != 1 || len(list.Items) != 1 || list.Items[0].Slug != "it-history-visible" {
		t.Fatalf("历史不该包含已下架作品: total=%d items=%+v", list.Total, list.Items)
	}
	if list.Items[0].ViewedAt.IsZero() {
		t.Fatal("viewedAt 不该是零值")
	}
}

func TestIntegrationHistoryRespectsRecordPreference(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-history-bbbbbbbbbbbb"
	seedMe(t, pool, sid)
	const slug = "it-history-pref"
	mkBarePublished(t, pool, slug)

	view := func() int64 {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/demos/"+slug+"/view", nil)
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
		NewRouter(h, nil, nil).ServeHTTP(httptest.NewRecorder(), req)
		var count int64
		if err := pool.QueryRow(context.Background(),
			"SELECT count(*) FROM demo_views WHERE demo_id = (SELECT id FROM demos WHERE slug = $1)", slug).Scan(&count); err != nil {
			t.Fatalf("统计浏览失败: %v", err)
		}
		return count
	}

	if got := view(); got != 1 {
		t.Fatalf("默认应当记录浏览，实际 %d 行", got)
	}

	// 关掉历史偏好。
	pref := prefCall(t, h, http.MethodPut, `{"key":"history.record","value":false}`, sid)
	if pref.Code != http.StatusOK {
		t.Fatalf("关掉历史偏好应 200，got %d: %s", pref.Code, pref.Body.String())
	}

	// 清掉已有行，再浏览一次：关掉之后不该写入。
	if _, err := pool.Exec(context.Background(),
		"DELETE FROM demo_views WHERE demo_id = (SELECT id FROM demos WHERE slug = $1)", slug); err != nil {
		t.Fatalf("清浏览行失败: %v", err)
	}
	if got := view(); got != 0 {
		t.Fatalf("关掉历史后不该再写入，实际 %d 行", got)
	}
}

func TestIntegrationHistoryRequiresSession(t *testing.T) {
	h, _, _ := newSortHandler(t)

	rec := historyCall(t, h, "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "请先登录") {
		t.Fatalf("401 文案不对: %s", rec.Body.String())
	}
}

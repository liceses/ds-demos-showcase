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

// 管理端账号列表：分页、查询、权限。

func adminUsersCall(t *testing.T, h *Handler, query, cookie string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/api/v1/admin/users"+query, nil)
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, r)
	return rec
}

func decodeAdminUsers(t *testing.T, rec *httptest.ResponseRecorder) api.AdminUserList {
	t.Helper()
	var list api.AdminUserList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析账号列表失败: %v（body=%s）", err, rec.Body.String())
	}
	return list
}

func TestIntegrationAdminUsersListAndFilter(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-adminusers-aaaaaaaaa"
	seedMe(t, pool, sid)
	mkAuthor(t, pool, "it-users-alice", "Alice", "")

	rec := adminUsersCall(t, h, "?pageSize=100", sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("列表应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	list := decodeAdminUsers(t, rec)
	if list.Total < 2 || len(list.Items) < 2 {
		t.Fatalf("至少应有本人与 alice 两行: total=%d len=%d", list.Total, len(list.Items))
	}
	var self, alice *api.AdminUser
	for i := range list.Items {
		switch list.Items[i].Username {
		case "it-me":
			self = &list.Items[i]
		case "it-users-alice":
			alice = &list.Items[i]
		}
	}
	if self == nil || alice == nil {
		t.Fatalf("列表里缺了本人或 alice: %+v", list.Items)
	}
	if self.Role != "admin" || self.Status != "active" {
		t.Fatalf("本人的角色/状态不对: %+v", self)
	}
	if alice.Email != nil {
		t.Fatalf("没有主邮箱行时 email 应为 null: %+v", alice.Email)
	}

	// 按用户名搜：只出 alice。
	list = decodeAdminUsers(t, adminUsersCall(t, h, "?q=it-users-alice", sid))
	if list.Total != 1 || list.Items[0].Username != "it-users-alice" {
		t.Fatalf("搜索只该命中 alice: %+v", list.Items)
	}

	// 按状态筛：每一行的状态都必须匹配（不假设库里有多少账号）。
	list = decodeAdminUsers(t, adminUsersCall(t, h, "?status=active&pageSize=100", sid))
	if len(list.Items) == 0 {
		t.Fatal("按 active 筛不该是空的：刚建的两个账号都是 active")
	}
	for _, item := range list.Items {
		if item.Status != "active" {
			t.Fatalf("按 active 筛出了 %s: %+v", item.Status, item)
		}
	}

	// 不存在的状态：空列表而不是报错。
	list = decodeAdminUsers(t, adminUsersCall(t, h, "?status=banned&pageSize=100", sid))
	for _, item := range list.Items {
		if item.Status != "banned" {
			t.Fatalf("按 banned 筛出了 %s", item.Status)
		}
	}
}

func TestIntegrationAdminUsersRequiresPermission(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-adminusers-bbbbbbbbbb"
	seedMe(t, pool, sid)

	if _, err := pool.Exec(context.Background(),
		"UPDATE accounts SET role = 'user' WHERE sub = 'ITSESSION0000000000000000AA'"); err != nil {
		t.Fatalf("改角色失败: %v", err)
	}

	rec := adminUsersCall(t, h, "", sid)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("没有 user.read 应 403，got %d: %s", rec.Code, rec.Body.String())
	}

	rec = adminUsersCall(t, h, "", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "请先登录") {
		t.Fatalf("401 文案不对: %s", rec.Body.String())
	}
}

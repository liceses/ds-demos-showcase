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

// 站点参数：默认值来自注册表、改一项写审计、类型校验、权限。

func settingsCall(t *testing.T, h *Handler, method, path, body, cookie string) *httptest.ResponseRecorder {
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

func TestIntegrationSiteSettingsReadAndUpdate(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-settings-aaaaaaaaaaaaaa"
	seedMe(t, pool, sid)

	rec := settingsCall(t, h, http.MethodGet, "/api/v1/admin/settings", "", sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("读站点参数应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var list api.SettingList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析站点参数失败: %v", err)
	}
	if len(list.Items) < 15 {
		t.Fatalf("首批 site 级参数应有 15 个，实际 %d", len(list.Items))
	}
	byKey := map[string]api.Setting{}
	for _, item := range list.Items {
		byKey[item.Key] = item
	}
	retention, ok := byKey["notify.retention_days"]
	if !ok {
		t.Fatalf("缺 notify.retention_days: %+v", list.Items)
	}
	// 没存过值行时读到的就是注册表默认值。
	if retention.Value != float64(90) {
		t.Fatalf("默认保留天数应为 90，实际 %v", retention.Value)
	}

	// 改成 30：存过之后 GET 必须看到 30，而不是默认值。
	rec = settingsCall(t, h, http.MethodPut, "/api/v1/admin/settings/notify.retention_days", `{"value":30}`, sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("改站点参数应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var updated api.Setting
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("解析改后参数失败: %v", err)
	}
	if updated.Value != float64(30) {
		t.Fatalf("改后取值不对: %v", updated.Value)
	}

	list = api.SettingList{}
	decodeSettings(t, settingsCall(t, h, http.MethodGet, "/api/v1/admin/settings", "", sid), &list)
	for _, item := range list.Items {
		if item.Key == "notify.retention_days" && item.Value != float64(30) {
			t.Fatalf("写后重读仍是默认值: %v", item.Value)
		}
	}

	// 审计：entity_type = setting，action = update。
	var audited int
	if err := pool.QueryRow(context.Background(),
		"SELECT count(*) FROM audit_log WHERE entity_type = 'setting' AND action = 'update'").Scan(&audited); err != nil {
		t.Fatalf("查审计失败: %v", err)
	}
	if audited < 1 {
		t.Fatal("改站点参数没有留下审计")
	}

	// 收尾：改回 90，免得影响其它用例（用户偏好那条以站点值为上限）。
	if rec := settingsCall(t, h, http.MethodPut, "/api/v1/admin/settings/notify.retention_days", `{"value":90}`, sid); rec.Code != http.StatusOK {
		t.Fatalf("恢复默认值失败: %d %s", rec.Code, rec.Body.String())
	}
}

func decodeSettings(t *testing.T, rec *httptest.ResponseRecorder, out *api.SettingList) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
		t.Fatalf("解析站点参数失败: %v（body=%s）", err, rec.Body.String())
	}
}

func TestIntegrationSiteSettingsRejectBadInput(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-settings-bbbbbbbbbbbbbb"
	seedMe(t, pool, sid)

	cases := []struct{ name, key, body string }{
		{"未知键", "nope.nope", `{"value":true}`},
		{"类型不符", "notify.retention_days", `{"value":"三十"}`},
		{"整数项给了小数", "page.default_size", `{"value":1.5}`},
	}
	for _, tc := range cases {
		rec := settingsCall(t, h, http.MethodPut, "/api/v1/admin/settings/"+tc.key, tc.body, sid)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s 应 400，got %d: %s", tc.name, rec.Code, rec.Body.String())
		}
	}
}

func TestIntegrationSiteSettingsRequiresPermission(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-settings-cccccccccccccc"
	seedMe(t, pool, sid)

	if _, err := pool.Exec(context.Background(),
		"UPDATE accounts SET role = 'user' WHERE sub = 'ITSESSION0000000000000000AA'"); err != nil {
		t.Fatalf("改角色失败: %v", err)
	}

	rec := settingsCall(t, h, http.MethodGet, "/api/v1/admin/settings", "", sid)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("没有 setting.write 读应 403，got %d", rec.Code)
	}
	rec = settingsCall(t, h, http.MethodPut, "/api/v1/admin/settings/notify.retention_days", `{"value":30}`, sid)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("没有 setting.write 写应 403，got %d", rec.Code)
	}
	rec = settingsCall(t, h, http.MethodGet, "/api/v1/admin/settings", "", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，got %d", rec.Code)
	}
}

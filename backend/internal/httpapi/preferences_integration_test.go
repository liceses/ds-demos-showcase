package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 偏好设置：读（默认值来自注册表）与写（一次一项、按类型校验）。

func prefCall(t *testing.T, h *Handler, method, body, cookie string) *httptest.ResponseRecorder {
	t.Helper()
	var r *http.Request
	if body == "" {
		r = httptest.NewRequest(method, "/api/v1/me/preferences", nil)
	} else {
		r = httptest.NewRequest(method, "/api/v1/me/preferences", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
	}
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, r)
	return rec
}

func preferencesOf(t *testing.T, rec *httptest.ResponseRecorder) api.PreferenceList {
	t.Helper()
	var list api.PreferenceList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析偏好列表失败: %v（body=%s）", err, rec.Body.String())
	}
	return list
}

func TestIntegrationPreferencesDefaultsAndUpdate(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-preferences-aaaaaaaaaa"
	seedMe(t, pool, sid)

	rec := prefCall(t, h, http.MethodGet, "", sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("读取偏好应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	list := preferencesOf(t, rec)
	if len(list.Items) != 3 {
		t.Fatalf("用户级注册项应有 3 个，实际 %d: %+v", len(list.Items), list.Items)
	}
	// 按 key 排序，且默认值来自注册表（不是代码）。
	want := map[string]any{"collection.public_default": false, "history.record": true, "notify.retention_days": float64(90)}
	for _, item := range list.Items {
		expected, ok := want[item.Key]
		if !ok {
			t.Fatalf("多出了注册表里没有的键: %s", item.Key)
		}
		if item.Value != expected {
			t.Fatalf("%s 的默认值不对: 期望 %v，实际 %v", item.Key, expected, item.Value)
		}
	}

	// 改一项布尔值。
	rec = prefCall(t, h, http.MethodPut, `{"key":"history.record","value":false}`, sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("改布尔偏好应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var updated api.Preference
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("解析改后偏好失败: %v", err)
	}
	if updated.Key != "history.record" || updated.Value != false {
		t.Fatalf("改后回执不对: %+v", updated)
	}

	// 再读一次：写入的值必须盖过默认值。
	list = preferencesOf(t, prefCall(t, h, http.MethodGet, "", sid))
	for _, item := range list.Items {
		if item.Key == "history.record" && item.Value != false {
			t.Fatalf("写后重读仍是默认值: %+v", item)
		}
	}

	// 数值项：不超过站点值（90）就通过。
	rec = prefCall(t, h, http.MethodPut, `{"key":"notify.retention_days","value":30}`, sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("改保留天数应 200，got %d: %s", rec.Code, rec.Body.String())
	}

	// 超过站点值：400，而不是静默写进一个站内不成立的数字。
	rec = prefCall(t, h, http.MethodPut, `{"key":"notify.retention_days","value":1000}`, sid)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("超过站点值应 400，got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestIntegrationPreferencesRejectBadInput(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-preferences-bbbbbbbbbb"
	seedMe(t, pool, sid)

	cases := []struct {
		name string
		body string
	}{
		{"未知键", `{"key":"nope.nope","value":true}`},
		{"类型不符", `{"key":"history.record","value":"yes"}`},
		{"数值不是整数", `{"key":"notify.retention_days","value":1.5}`},
		{"数值下界", `{"key":"notify.retention_days","value":0}`},
	}
	for _, tc := range cases {
		rec := prefCall(t, h, http.MethodPut, tc.body, sid)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s 应 400，got %d: %s", tc.name, rec.Code, rec.Body.String())
		}
	}
}

func TestIntegrationPreferencesRequireSession(t *testing.T) {
	h, _, _ := newSortHandler(t)

	for _, tc := range []struct{ method, body string }{
		{http.MethodGet, ""},
		{http.MethodPut, `{"key":"history.record","value":true}`},
	} {
		rec := prefCall(t, h, tc.method, tc.body, "")
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s 未登录应 401，got %d", tc.method, rec.Code)
		}
		if !strings.Contains(rec.Body.String(), "请先登录") {
			t.Fatalf("%s 的 401 文案不对: %s", tc.method, rec.Body.String())
		}
	}
}

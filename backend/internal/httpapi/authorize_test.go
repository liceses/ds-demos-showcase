package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 适配层的单测：不连库，SessionReader 与 PermissionChecker 都是假实现。
//
// 这里钉的是「HTTP ↔ 领域」那一步：401/403/503 的状态码与文案、以及未接线时
// 不许先碰数据库。至于「谁算登录、暂停放行、封禁拒绝」，判定在 Authorizer 里，
// 由身份域的单测与 httpapi 的集成用例钉住——本文件不重复验一遍。

// stubSessions 是 SessionReader 的替身：一张「会话 ID → 账号」表，
// 表里没有的会话按生产端口径回 ErrUnauthorized（不存在/过期/吊销不区分）。
type stubSessions struct {
	accounts map[string]identity.Account
	err      error
}

func (s stubSessions) Me(_ context.Context, sessionID string) (identity.Account, error) {
	if s.err != nil {
		return identity.Account{}, s.err
	}
	account, ok := s.accounts[sessionID]
	if !ok {
		return identity.Account{}, identity.ErrUnauthorized
	}
	return account, nil
}

// stubPermissions 是 PermissionChecker 的替身。err 模拟「查询本身坏了」——
// 那是故障，不是「没权限」。
type stubPermissions struct {
	allowed bool
	err     error
}

func (s stubPermissions) HasPermission(_ context.Context, _, _ string) (bool, error) {
	return s.allowed, s.err
}

// wiredHandler 造一个鉴权已接线的 Handler。用 New 而不是结构体字面量，
// 是为了让测试走与生产同一条装配路径；装配后再替换 Authorizer 的两个依赖。
func wiredHandler(sessions identity.SessionReader, permissions identity.PermissionChecker) *Handler {
	h := New(nil, nil, nil, nil, nil)
	h.authorizer = identity.NewAuthorizer(sessions, permissions)
	return h
}

func actorRequest(cookie string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/api/v1/me/profile", nil)
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
	}
	return r
}

// 401 不区分原因：没带会话、会话不存在、会话已吊销必须是同一份响应体。
// 区分了等于给攻击者一个免费的会话探测器。
func TestRequireActorMapsSessionErrors(t *testing.T) {
	active := identity.Account{ID: 7, UserID: 11, Sub: "sub-7", Role: "moderator", Status: "active"}
	sessions := stubSessions{accounts: map[string]identity.Account{
		"sid":       active,
		"suspended": {ID: 5, UserID: 6, Sub: "sub-5", Role: "user", Status: "suspended"},
		"banned":    {ID: 3, UserID: 4, Sub: "sub-3", Role: "admin", Status: "banned"},
	}}
	h := wiredHandler(sessions, stubPermissions{})

	// 没带会话 / 会话不存在：逐字相同的 401。
	noCookie := httptest.NewRecorder()
	if _, ok := h.requireActor(context.Background(), noCookie, actorRequest("")); ok {
		t.Fatal("没带会话不该放行")
	}
	unknown := httptest.NewRecorder()
	if _, ok := h.requireActor(context.Background(), unknown, actorRequest("gone")); ok {
		t.Fatal("不存在的会话不该放行")
	}
	for _, rec := range []*httptest.ResponseRecorder{noCookie, unknown} {
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("未登录应 401，实际 %d（body=%s）", rec.Code, rec.Body.String())
		}
		// 会话端点的 401 说「请先登录」，不是登录表单那句「邮箱或密码不对」。
		if got, want := rec.Body.String(), "{\"code\":\"unauthorized\",\"message\":\"请先登录\"}\n"; got != want {
			t.Fatalf("401 响应体变了：\n got %q\nwant %q", got, want)
		}
	}
	if noCookie.Body.String() != unknown.Body.String() {
		t.Fatalf("没带会话与无效会话的响应体必须一致：%q vs %q", noCookie.Body.String(), unknown.Body.String())
	}

	// 封禁：403 + 身份域既有文案。与未登录分开——401 该去登录页，403 该提示无权。
	banned := httptest.NewRecorder()
	if _, ok := h.requireActor(context.Background(), banned, actorRequest("banned")); ok {
		t.Fatal("封禁账号不该放行")
	}
	if banned.Code != http.StatusForbidden {
		t.Fatalf("封禁应 403，实际 %d（body=%s）", banned.Code, banned.Body.String())
	}
	if got, want := banned.Body.String(), "{\"code\":\"forbidden\",\"message\":\"账号已被封禁\"}\n"; got != want {
		t.Fatalf("封禁的响应体变了：\n got %q\nwant %q", got, want)
	}

	// 读会话本身失败：故障不是判定，原样交给身份域错误映射（未知错误 503），
	// 不能折成 401——数据库抖一下就把人踢到登录页，而他重新登录也还是不通。
	brokenHandler := wiredHandler(stubSessions{err: errors.New("stub: 读会话失败")}, stubPermissions{})
	broken := httptest.NewRecorder()
	if _, ok := brokenHandler.requireActor(context.Background(), broken, actorRequest("sid")); ok {
		t.Fatal("读会话失败不该放行")
	}
	if broken.Code != http.StatusServiceUnavailable {
		t.Fatalf("读会话失败应 503，实际 %d（body=%s）", broken.Code, broken.Body.String())
	}
	var errBody api.Error
	if err := json.Unmarshal(broken.Body.Bytes(), &errBody); err != nil {
		t.Fatalf("错误响应不合法: %v", err)
	}
	if errBody.Code != api.Unavailable || errBody.Message != "服务暂时不可用" {
		t.Fatalf("故障的响应体不对: %+v", errBody)
	}

	// 正常与暂停：适配层不自己判状态，两者都放行，Actor 逐字段来自会话。
	for _, tc := range []struct {
		name, cookie string
		want         identity.Actor
	}{
		{"正常账号", "sid", identity.Actor{AccountID: 7, UserID: 11, Sub: "sub-7", Role: "moderator", Status: "active"}},
		{"暂停账号", "suspended", identity.Actor{AccountID: 5, UserID: 6, Sub: "sub-5", Role: "user", Status: "suspended"}},
	} {
		rec := httptest.NewRecorder()
		actor, ok := h.requireActor(context.Background(), rec, actorRequest(tc.cookie))
		if !ok {
			t.Fatalf("%s 应当放行，实际 %d（body=%s）", tc.name, rec.Code, rec.Body.String())
		}
		if actor != tc.want {
			t.Fatalf("%s 的 Actor 不对：\n got %+v\nwant %+v", tc.name, actor, tc.want)
		}
	}
}

// 未接线（没配库 / 身份域没接上）：503，且必须先于读会话——没接线时不该有
// 任何「看起来像登录失败」的响应，那会把运维问题说给用户听。
func TestRequireActorNotWired(t *testing.T) {
	h := New(nil, nil, nil, nil, nil)

	rec := httptest.NewRecorder()
	// 带着一个看起来有效的 cookie 也一样：接线检查在最前面。
	if _, ok := h.requireActor(context.Background(), rec, actorRequest("sid")); ok {
		t.Fatal("未接线不该放行")
	}
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("未接线应 503，实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	if got, want := rec.Body.String(), "{\"code\":\"unavailable\",\"message\":\"核心资料暂不可访问\"}\n"; got != want {
		t.Fatalf("未接线的响应体变了：\n got %q\nwant %q", got, want)
	}

	// 身份域自己的 /me 未接线时说的是「服务暂时不可用」，与数据端点那句不同——
	// 这是改造前就存在的两句话，迁移不顺手改字。
	meRec := httptest.NewRecorder()
	h.GetMe(meRec, actorRequest("sid"))
	if meRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("当前账号未接线应 503，实际 %d（body=%s）", meRec.Code, meRec.Body.String())
	}
	if got, want := meRec.Body.String(), "{\"code\":\"unavailable\",\"message\":\"服务暂时不可用\"}\n"; got != want {
		t.Fatalf("当前账号未接线的响应体变了：\n got %q\nwant %q", got, want)
	}

	for name, call := range map[string]func(w http.ResponseWriter, r *http.Request){
		"本人资料": func(w http.ResponseWriter, r *http.Request) { h.GetMyProfile(w, r) },
		"浏览历史": func(w http.ResponseWriter, r *http.Request) { h.ListMyHistory(w, r, api.ListMyHistoryParams{}) },
		"收藏夹":  func(w http.ResponseWriter, r *http.Request) { h.ListMyCollections(w, r) },
		"通知": func(w http.ResponseWriter, r *http.Request) {
			h.ListMyNotifications(w, r, api.ListMyNotificationsParams{})
		},
	} {
		rec := httptest.NewRecorder()
		call(rec, actorRequest("sid"))
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("%s 未接线应 503，实际 %d（body=%s）", name, rec.Code, rec.Body.String())
		}
		if got, want := rec.Body.String(), "{\"code\":\"unavailable\",\"message\":\"核心资料暂不可访问\"}\n"; got != want {
			t.Fatalf("%s 未接线的响应体变了：\n got %q\nwant %q", name, got, want)
		}
	}
}

// 适配层的 503 文案「核心资料暂不可访问」只在 authorizer 未接线时从这里发出。
// 生产装配（cmd/api）里身份域与库由同一个 HasDatabase 分支一起接、一起不接，所以
// 「identity 未接线但 queries 已接」这个组合只有单测才造得出来；缺库运行时，
// demos_submit 这类端点自己的依赖判空先回「服务暂时不可用」，轮不到适配层；
// 没有那层判空的 /me/profile 等仍回这句，已由 TestRequireActorNotWired 钉住。
func TestAdapterUnavailableCopy(t *testing.T) {
	// 单测专属状态：queries 已接，身份域没接，于是 New 不构造 Authorizer。
	h := New(nil, store.New(nil), nil, nil, nil)
	rec := httptest.NewRecorder()
	if _, ok := h.requireActor(context.Background(), rec, actorRequest("sid")); ok {
		t.Fatal("未接线不该放行")
	}
	if got, want := rec.Body.String(), "{\"code\":\"unavailable\",\"message\":\"核心资料暂不可访问\"}\n"; got != want {
		t.Fatalf("适配层的 503 文案变了：\n got %q\nwant %q", got, want)
	}

	// 缺库（两者都 nil）时端点自己的依赖判空先开口：投稿回「服务暂时不可用」，
	// 不是适配层那句。
	noDB := New(nil, nil, nil, nil, nil)
	submitRec := httptest.NewRecorder()
	noDB.SubmitDemo(submitRec, actorRequest("sid"), api.SubmitDemoParams{})
	if got, want := submitRec.Body.String(), "{\"code\":\"unavailable\",\"message\":\"服务暂时不可用\"}\n"; got != want {
		t.Fatalf("投稿端点自己的未接线文案变了：\n got %q\nwant %q", got, want)
	}
}

// 所有「只要登录」的端点共用同一个 401：没带会话时逐字相同。这条也钉住 /me/demos
// 的文案——它以前走身份域的错误映射，说的是登录表单那句「邮箱或密码不对」；
// 现在与其他会话端点一样是「请先登录」（会话没了该去登录，不是密码错了）。
func TestSessionEndpointsShareUnauthorized(t *testing.T) {
	h := wiredHandler(stubSessions{accounts: map[string]identity.Account{}}, stubPermissions{})
	want := "{\"code\":\"unauthorized\",\"message\":\"请先登录\"}\n"

	calls := map[string]func(w http.ResponseWriter, r *http.Request){
		"当前账号": func(w http.ResponseWriter, r *http.Request) { h.GetMe(w, r) },
		"本人资料": func(w http.ResponseWriter, r *http.Request) { h.GetMyProfile(w, r) },
		"浏览历史": func(w http.ResponseWriter, r *http.Request) { h.ListMyHistory(w, r, api.ListMyHistoryParams{}) },
		"收藏夹":  func(w http.ResponseWriter, r *http.Request) { h.ListMyCollections(w, r) },
		"通知": func(w http.ResponseWriter, r *http.Request) {
			h.ListMyNotifications(w, r, api.ListMyNotificationsParams{})
		},
		"偏好列表": func(w http.ResponseWriter, r *http.Request) { h.ListMyPreferences(w, r) },
		"改偏好":  func(w http.ResponseWriter, r *http.Request) { h.UpdateMyPreference(w, r) },
		"我的作品": func(w http.ResponseWriter, r *http.Request) { h.ListMyDemos(w, r, api.ListMyDemosParams{}) },
	}
	for name, call := range calls {
		rec := httptest.NewRecorder()
		call(rec, actorRequest(""))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s 未登录应 401，实际 %d（body=%s）", name, rec.Code, rec.Body.String())
		}
		if got := rec.Body.String(); got != want {
			t.Fatalf("%s 的 401 与其他会话端点不一致：\n got %q\nwant %q", name, got, want)
		}
	}
}

// 带权限键的入口：本票没有端点用它（收藏、历史、通知都只要登录），但下一批迁移
// 要用，所以现在就把「无权限 403 用调用点的中文」「查权限失败 503」钉住。
func TestRequireActorPermissionMapsErrors(t *testing.T) {
	active := identity.Account{ID: 7, UserID: 11, Sub: "sub-7", Role: "admin", Status: "active"}
	sessions := stubSessions{accounts: map[string]identity.Account{"sid": active}}

	t.Run("有权限", func(t *testing.T) {
		h := wiredHandler(sessions, stubPermissions{allowed: true})
		rec := httptest.NewRecorder()
		actor, ok := h.requireActorPermission(context.Background(), rec, actorRequest("sid"), "demo.publish", "无权发布")
		if !ok {
			t.Fatalf("有权限应当放行，实际 %d（body=%s）", rec.Code, rec.Body.String())
		}
		if actor.Sub != "sub-7" {
			t.Fatalf("Actor 不对: %+v", actor)
		}
	})

	t.Run("无权限用调用点的文案", func(t *testing.T) {
		h := wiredHandler(sessions, stubPermissions{allowed: false})
		rec := httptest.NewRecorder()
		if _, ok := h.requireActorPermission(context.Background(), rec, actorRequest("sid"), "demo.publish", "无权发布"); ok {
			t.Fatal("无权限不该放行")
		}
		if rec.Code != http.StatusForbidden {
			t.Fatalf("无权限应 403，实际 %d（body=%s）", rec.Code, rec.Body.String())
		}
		var body api.Error
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("错误响应不合法: %v", err)
		}
		if body.Code != api.Forbidden || body.Message != "无权发布" {
			t.Fatalf("403 文案应当是调用点传的那句: %+v", body)
		}
	})

	t.Run("查权限失败", func(t *testing.T) {
		h := wiredHandler(sessions, stubPermissions{err: errors.New("stub: 查权限失败")})
		rec := httptest.NewRecorder()
		if _, ok := h.requireActorPermission(context.Background(), rec, actorRequest("sid"), "demo.publish", "无权发布"); ok {
			t.Fatal("查权限失败不该放行")
		}
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("查权限失败应 503，实际 %d（body=%s）", rec.Code, rec.Body.String())
		}
	})

	t.Run("未登录先于权限", func(t *testing.T) {
		h := wiredHandler(sessions, stubPermissions{allowed: false})
		rec := httptest.NewRecorder()
		if _, ok := h.requireActorPermission(context.Background(), rec, actorRequest(""), "demo.publish", "无权发布"); ok {
			t.Fatal("没会话不该放行")
		}
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("没会话应 401（不是 403），实际 %d（body=%s）", rec.Code, rec.Body.String())
		}
	})

	t.Run("未接线", func(t *testing.T) {
		h := New(nil, nil, nil, nil, nil)
		rec := httptest.NewRecorder()
		if _, ok := h.requireActorPermission(context.Background(), rec, actorRequest("sid"), "demo.publish", "无权发布"); ok {
			t.Fatal("未接线不该放行")
		}
		if got, want := rec.Body.String(), "{\"code\":\"unavailable\",\"message\":\"核心资料暂不可访问\"}\n"; got != want {
			t.Fatalf("未接线的响应体变了：\n got %q\nwant %q", got, want)
		}
	})
}

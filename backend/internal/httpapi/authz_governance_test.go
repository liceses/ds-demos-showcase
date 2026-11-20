package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// 治理端的权限门在传输层的三句话：无权限 403、封禁 403、未接线 503。
//
// 这三句话是**接口**：前端按状态码分流，读者按文案判断下一步。九处门从「各自读会话 +
// 各自查权限」搬到 Authorizer 之后，状态码与中文都必须逐字不变——所以这里用假会话与
// 假权限表把它们按住，不连库，也不需要一条真账号。
//
// 十三个入口对应九处门：分类词表、站点参数、审计各一道门管两个端点，站点公告一道门
// 管三个端点。收件箱是唯一「任意一项即可」的门，它的权限集合由调用点表达（demo.review /
// report.handle / setting.write），无权限时说的是「没有管理权限」。
//
// 公告端与站点参数共用 setting.write 这一道门，也就共用那句「没有改站点参数的权限」——
// 对公告读起来别扭，但两者是同一个运营动作；这里逐字按住，免得哪天有人「顺手改顺口」。
func TestGovernancePermissionGates(t *testing.T) {
	// 无权限：调用点传进来的那句中文，一个字都不能变。
	t.Run("无权限用调用点的中文", func(t *testing.T) {
		active := identity.Account{ID: 7, UserID: 11, Sub: "sub-7", Role: "admin", Status: "active"}
		h := wiredHandler(stubSessions{accounts: map[string]identity.Account{"sid": active}}, stubPermissions{allowed: false})
		for _, tc := range governanceEntryPoints() {
			rec := httptest.NewRecorder()
			tc.call(h, rec, actorRequest("sid"))
			assertErrorResponse(t, tc.name, rec, http.StatusForbidden, api.Forbidden, tc.forbidden)
		}
	})

	// 封禁：统一 403 + 身份域那句原话。改造前治理端也是这条映射（Me 对 banned 回
	// ErrAccountBanned，再经身份域错误映射成 403），迁移只是换了实现，不换话。
	t.Run("封禁统一 403 与身份域原话", func(t *testing.T) {
		banned := identity.Account{ID: 3, UserID: 4, Sub: "sub-3", Role: "admin", Status: "banned"}
		h := wiredHandler(stubSessions{accounts: map[string]identity.Account{"banned": banned}}, stubPermissions{allowed: true})
		for _, tc := range governanceEntryPoints() {
			rec := httptest.NewRecorder()
			tc.call(h, rec, actorRequest("banned"))
			assertErrorResponse(t, tc.name, rec, http.StatusForbidden, api.Forbidden, "账号已被封禁")
		}
	})

	// 未接线：503，且先于读会话——没接线时不该有任何「看起来像登录失败」的响应。
	t.Run("未接线先于读会话", func(t *testing.T) {
		h := New(nil, nil, nil, nil, nil)
		for _, tc := range governanceEntryPoints() {
			rec := httptest.NewRecorder()
			tc.call(h, rec, actorRequest("sid"))
			assertErrorResponse(t, tc.name, rec, http.StatusServiceUnavailable, api.Unavailable, "核心资料暂不可访问")
		}
	})

	// 查权限失败不是判定，是故障：503。九处门走身份域错误映射那句「服务暂时不可用」，
	// 收件箱也是同一句。改造前其中八处用 unavailable 说的是「核心资料暂不可访问」——
	// 两句话都是 503、都是故障提示，这里钉住现在说的是哪一句，免得下一次改动悄悄换词。
	t.Run("查权限失败是故障不是拒绝", func(t *testing.T) {
		active := identity.Account{ID: 7, UserID: 11, Sub: "sub-7", Role: "admin", Status: "active"}
		h := wiredHandler(stubSessions{accounts: map[string]identity.Account{"sid": active}},
			stubPermissions{err: errors.New("stub: 查权限失败")})
		for _, tc := range governanceEntryPoints() {
			rec := httptest.NewRecorder()
			tc.call(h, rec, actorRequest("sid"))
			assertErrorResponse(t, tc.name, rec, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		}
	})

	// 未登录：401 与其余会话端点同一句话。治理端不另说「邮箱或密码不对」——
	// 那会让刚登录过的人去重试密码。
	t.Run("未登录与其余会话端点同一句话", func(t *testing.T) {
		h := wiredHandler(stubSessions{accounts: map[string]identity.Account{}}, stubPermissions{allowed: true})
		for _, tc := range governanceEntryPoints() {
			rec := httptest.NewRecorder()
			tc.call(h, rec, actorRequest(""))
			assertErrorResponse(t, tc.name, rec, http.StatusUnauthorized, api.Unauthorized, "请先登录")
		}
	})
}

// governanceEntryPoint 是一个「带治理端权限门的入口」：名字、无权限时该说的话、
// 以及怎么调用它（生成代码的签名各不相同，只能各包一层）。
type governanceEntryPoint struct {
	name      string
	forbidden string
	call      func(h *Handler, w http.ResponseWriter, r *http.Request)
}

func governanceEntryPoints() []governanceEntryPoint {
	return []governanceEntryPoint{
		{"分类词表列表", "没有改分类词表的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.ListAdminClassifications(w, r, api.ListAdminClassificationsParams{})
		}},
		{"改分类词表", "没有改分类词表的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.UpdateAdminClassification(w, r, 1)
		}},
		{"站点参数列表", "没有改站点参数的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.ListSiteSettings(w, r)
		}},
		{"改站点参数", "没有改站点参数的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.UpdateSiteSetting(w, r, "notify.retention_days")
		}},
		{"公告列表", "没有改站点参数的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.ListAdminAnnouncements(w, r, api.ListAdminAnnouncementsParams{})
		}},
		{"发公告", "没有改站点参数的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.CreateAnnouncement(w, r)
		}},
		{"改公告", "没有改站点参数的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.UpdateAnnouncement(w, r, 1)
		}},
		{"账号列表", "没有查看账号的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.ListAdminUsers(w, r, api.ListAdminUsersParams{})
		}},
		{"改角色", "没有改角色的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.SetAdminUserRole(w, r, "author-target")
		}},
		{"改账号状态", "没有改账号状态的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.SetAdminUserStatus(w, r, "author-target")
		}},
		{"审计列表", "没有读审计的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.ListAuditLog(w, r, api.ListAuditLogParams{})
		}},
		{"审计详情", "没有读审计的权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.GetAuditLog(w, r, 1)
		}},
		{"收件箱", "没有管理权限", func(h *Handler, w http.ResponseWriter, r *http.Request) {
			h.GetAdminInbox(w, r)
		}},
	}
}

// assertErrorResponse 断言状态码、错误码与中文三者都逐字一致。
// 迁移只该换实现，不该换读者看到的东西。
func assertErrorResponse(t *testing.T, name string, rec *httptest.ResponseRecorder, wantStatus int, wantCode api.ErrorCode, wantMessage string) {
	t.Helper()
	var body api.Error
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("%s 的响应不是合法错误体: %v（body=%s）", name, err, rec.Body.String())
	}
	if rec.Code != wantStatus || body.Code != wantCode || body.Message != wantMessage {
		t.Fatalf("%s 的响应变了：got (%d, %q, %q)，want (%d, %q, %q)",
			name, rec.Code, body.Code, body.Message, wantStatus, wantCode, wantMessage)
	}
}

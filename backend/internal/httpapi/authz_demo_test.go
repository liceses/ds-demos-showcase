package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// 这两条用例钉的是本票新加的那层胶水：一份拒绝映射、两条取同一份词的路径。
// 判定本身（谁算登录、暂停放行、封禁拒绝）在身份域的 Authorizer 里，由那边的单测
// 与 httpapi 的集成用例钉住，这里不重复验一遍。

// authRejection 是全仓唯一的「鉴权拒绝 → 状态码 + 错误码 + 中文」映射。
// 它同时服务两条路：适配方法直接写响应，以及自带错误链的调用点 / 批量导入的逐条结果。
func TestAuthRejection(t *testing.T) {
	const forbidden = "没有发布权限"
	for _, tc := range []struct {
		name       string
		err        error
		forbidden  string
		wantStatus int
		wantCode   api.ErrorCode
		wantMsg    string
		wantOK     bool
	}{
		{"未登录", identity.ErrUnauthorized, forbidden, http.StatusUnauthorized, api.Unauthorized, "请先登录", true},
		{"封禁用身份域原话", identity.ErrAccountBanned, forbidden, http.StatusForbidden, api.Forbidden, "账号已被封禁", true},
		{"无权限用调用点文案", identity.ErrForbidden, forbidden, http.StatusForbidden, api.Forbidden, forbidden, true},
		{"无权限缺文案时兜底", identity.ErrForbidden, "", http.StatusForbidden, api.Forbidden, "没有权限", true},
		{"故障不是判定", errors.New("stub: 库挂了"), forbidden, 0, "", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			status, code, msg, ok := authRejection(tc.err, tc.forbidden)
			if ok != tc.wantOK {
				t.Fatalf("是否算鉴权拒绝不对：got %v，want %v（err=%v）", ok, tc.wantOK, tc.err)
			}
			if !ok {
				return
			}
			if status != tc.wantStatus || code != tc.wantCode || msg != tc.wantMsg {
				t.Fatalf("映射不对：got (%d, %q, %q)，want (%d, %q, %q)",
					status, code, msg, tc.wantStatus, tc.wantCode, tc.wantMsg)
			}
		})
	}
}

// 同一条判定有两条取用方式：
//
//   - demoActorForPermission：只查不写，把错误交回调用链。批量导入靠它把**每一条**的
//     失败原因写进逐条结果，而不是让整批变成一次 401/403；
//   - requireDemoActor：查完直接写 HTTP 响应，给单条端点用。
//
// 两条路的放行判定、状态码与错误码必须逐项一致；403/401 连文案也要一致。
// 唯一的例外是「故障」那两类（查权限失败 / 未接线）：它们不是判定，503 的中文沿用
// 各调用链改造前的原话（发布、裁决、模型导入说「服务暂时不可用」，数据端点说
// 「核心资料暂不可访问」），所以这里只比状态码与错误码，不比文案。
func TestDemoActorPermissionTwoPathsAgree(t *testing.T) {
	const forbidden = "没有发布权限"
	const publishDenied = "没有发布权限"

	active := identity.Account{ID: 7, UserID: 11, Sub: "sub-7", Role: "admin", Status: "active"}
	banned := identity.Account{ID: 3, UserID: 4, Sub: "sub-3", Role: "admin", Status: "banned"}
	sessions := stubSessions{accounts: map[string]identity.Account{"sid": active, "banned": banned}}
	wantActor := demo.Actor{AccountID: 7, UserID: 11, Role: "admin"}

	for _, tc := range []struct {
		name        string
		permissions identity.PermissionChecker
		wired       bool
		cookie      string
		wantStatus  int
		wantMsg     string // 空串 = 故障路径，文案本来就各是各的原话，只比状态码
	}{
		{"有权限", stubPermissions{allowed: true}, true, "sid", 0, ""},
		{"没会话", stubPermissions{allowed: true}, true, "", http.StatusUnauthorized, "请先登录"},
		{"封禁", stubPermissions{allowed: true}, true, "banned", http.StatusForbidden, "账号已被封禁"},
		{"无权限", stubPermissions{allowed: false}, true, "sid", http.StatusForbidden, publishDenied},
		{"查权限失败", stubPermissions{err: errors.New("stub: 查权限失败")}, true, "sid", http.StatusServiceUnavailable, ""},
		{"未接线", nil, false, "sid", http.StatusServiceUnavailable, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := New(nil, nil, nil, nil, nil)
			if tc.wired {
				h.authorizer = identity.NewAuthorizer(sessions, tc.permissions)
			}
			ctx := context.Background()

			// 路径一：只查不写。调用链自己映射，这里用同一份 authRejection 复现那段映射。
			actorQuiet, err := h.demoActorForPermission(ctx, actorRequest(tc.cookie), demo.PermPublish)

			// 路径二：适配方法直接写响应。
			rec := httptest.NewRecorder()
			actorHTTP, ok := h.requireDemoActor(ctx, rec, actorRequest(tc.cookie), demo.PermPublish, forbidden)

			if err == nil {
				if !ok {
					t.Fatalf("只查不写放行了，写响应却拒绝：%d（body=%s）", rec.Code, rec.Body.String())
				}
				if actorQuiet != wantActor || actorHTTP != wantActor {
					t.Fatalf("两条路折出的作品域 Actor 不一致：\n quiet %+v\n http  %+v\n want  %+v",
						actorQuiet, actorHTTP, wantActor)
				}
				return
			}
			if ok {
				t.Fatal("只查不写拒绝了，写响应却放行——两条路的判定不一致")
			}

			statusQuiet, codeQuiet, msgQuiet, rejected := authRejection(err, forbidden)
			if !rejected {
				// 故障：各调用链的兜底一律是 503 + unavailable。
				statusQuiet, codeQuiet = http.StatusServiceUnavailable, api.Unavailable
			}

			var body api.Error
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("写响应那条路的错误体不合法: %v（body=%s）", err, rec.Body.String())
			}
			if rec.Code != statusQuiet || body.Code != codeQuiet {
				t.Fatalf("两条路的错误不一致：quiet (%d, %q)，http (%d, %q)",
					statusQuiet, codeQuiet, rec.Code, body.Code)
			}
			if tc.wantStatus != 0 && rec.Code != tc.wantStatus {
				t.Fatalf("状态码不对：got %d，want %d（body=%s）", rec.Code, tc.wantStatus, rec.Body.String())
			}
			if tc.wantMsg != "" && (body.Message != tc.wantMsg || msgQuiet != tc.wantMsg) {
				t.Fatalf("文案不对：quiet %q，http %q，want %q", msgQuiet, body.Message, tc.wantMsg)
			}
		})
	}
}

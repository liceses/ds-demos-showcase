package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// errAuthNotWired 是「会话鉴权没接线」的日志原文，必须与改造前各 handler 里那句一致：
// 它只进日志，响应体由 unavailable 统一给。写成同一个值，排障时不会因为文案不同
// 而误以为是两条不同的故障。
var errAuthNotWired = errors.New("database not configured")

// errNotWired 是「只查不写」那条路的未接线哨兵：调用链各自把它映射成 503
// （发布 / 裁决 / 模型导入与渠道都说「服务暂时不可用」）。与上面那个只进日志的
// errAuthNotWired 分开，是因为前者的响应体由 unavailable 统一给，后者的响应体由
// 每条调用链自己写——合成一个会顺手改掉读者看到的字。
var errNotWired = errors.New("httpapi: 依赖未接线")

// requireActor 是「只要登录」的数据端点的入口：接线检查 → 读会话 cookie → Authorizer →
// 错误映射。失败时已经写好响应，调用点直接 return，不再各自判空、各自 if。
//
// 这一层只做「HTTP ↔ 领域」的翻译：谁算登录、封禁与暂停怎么处理属于身份域的
// Authorizer，cookie 怎么读属于传输层。业务判定不再出现在 handler 的 if 里。
//
// 接线检查那句 503 是「核心资料暂不可访问」，只在 authorizer 未接线时从这里发出。
// 生产装配（cmd/api）里身份域与库由同一个 HasDatabase 分支一起接、一起不接，所以
// 「identity 未接线但 queries 已接」这个组合只有单测构造得出来：缺库运行（两者都
// nil）时，demos_submit 这类端点自己的依赖判空先回「服务暂时不可用」，轮不到这里；
// 而 /me/profile、收藏夹这类端点没有那层判空，仍落到这里回改造前的原话。两句话都是
// 既有事实，迁移不顺手改读者看到的字。
func (h *Handler) requireActor(ctx context.Context, w http.ResponseWriter, r *http.Request) (identity.Actor, bool) {
	if h.authorizer == nil {
		unavailable(w, errAuthNotWired)
		return identity.Actor{}, false
	}
	return h.sessionActor(ctx, w, r)
}

// requireActorIdentity 给身份域自己的会话端点（GET /me）用。判定与 requireActor 完全
// 相同，唯一的差别是「未接线」那句 503：/me 改造前回「服务暂时不可用」，数据端点回
// 「核心资料暂不可访问」。两句话都是既有事实，迁移不顺手改读者看到的字。
func (h *Handler) requireActorIdentity(ctx context.Context, w http.ResponseWriter, r *http.Request) (identity.Actor, bool) {
	if h.authorizer == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return identity.Actor{}, false
	}
	return h.sessionActor(ctx, w, r)
}

// sessionActor 是几条「只要登录」入口共用的中间段：读 cookie → Authorizer → 映射。
// 顺序固定在这里；各入口只在「接线检查说哪句话」上有差别。
func (h *Handler) sessionActor(ctx context.Context, w http.ResponseWriter, r *http.Request) (identity.Actor, bool) {
	actor, err := h.authorizer.Require(ctx, readSessionCookie(r))
	if err != nil {
		// Require 不产生 ErrForbidden（那是权限入口的事），所以这里没有 403 文案要传；
		// 传空串只是为了让两条路径共用同一个映射函数。
		h.writeAuthError(w, err, "")
		return identity.Actor{}, false
	}
	return actor, true
}

// requireActorPermission 是「要登录 + 一个权限键」的入口，给带权限门的端点用：
// 顺序与 requireActor 相同，只在 Authorizer 那一步多一个权限键。forbidden 是
// 「无权限」时写给读者的中文：同一类 403，治理端与作者端的说法不同，
// 文案由调用点决定，领域不产生中文。
func (h *Handler) requireActorPermission(ctx context.Context, w http.ResponseWriter, r *http.Request, permissionKey, forbidden string) (identity.Actor, bool) {
	if h.authorizer == nil {
		unavailable(w, errAuthNotWired)
		return identity.Actor{}, false
	}
	actor, err := h.authorizer.RequirePermission(ctx, readSessionCookie(r), permissionKey)
	if err != nil {
		h.writeAuthError(w, err, forbidden)
		return identity.Actor{}, false
	}
	return actor, true
}

// sessionRequiredMessage 是「会话端点」的 401 文案。
//
// 同一个 401 码，两种读者：登录表单里的「邮箱或密码不对」说的是「你填的那个不成立」；
// 而 /me、/me/profile 这类受保护端点的读者是「会话没了」，他要的是「去登录」。
// 文案混用会让刚登录过的人对着「密码不对」去重试密码。
const sessionRequiredMessage = "请先登录"

// authRejection 把 Authorizer 的拒绝摊成「状态码 + 错误码 + 中文」：
//   - 未登录 → 401「请先登录」。**不区分原因**：区分了等于给攻击者一个免费的会话探测器；
//   - 封禁 → 403，文案取身份域既有的「账号已被封禁」，与 /me 同一句话；
//   - 无权限 → 403，文案由调用点传入。
//
// 第四个返回值是 false 表示这**不是判定，是故障**（未接线、读会话失败、查权限失败）：
// 它必须由调用方交给各自的兜底（多半是 503），不能在这里折成 401/403——数据库抖一下
// 就把人踢到登录页，而他重新登录也还是不通。
//
// 单独抽成纯函数，是因为有两条路要取同一份词：一条是适配方法直接写响应
// （writeAuthError），另一条是自带错误链的调用点（发布、裁决、模型导入）与批量导入的
// 逐条结果（modelErrorParts）。两份映射迟早会漂成两种说法。
func authRejection(err error, forbidden string) (status int, code api.ErrorCode, message string, ok bool) {
	switch {
	case errors.Is(err, identity.ErrUnauthorized):
		return http.StatusUnauthorized, api.Unauthorized, sessionRequiredMessage, true
	case errors.Is(err, identity.ErrAccountBanned):
		return http.StatusForbidden, api.Forbidden, messageOf(err), true
	case errors.Is(err, identity.ErrForbidden):
		// 正常路径上 forbidden 由调用点传进来；requireActor 那边理论上收不到这个错误，
		// 真收就说明领域契约变了——给一句兜底，不把空文案发出去。
		if forbidden == "" {
			forbidden = "没有权限"
		}
		return http.StatusForbidden, api.Forbidden, forbidden, true
	}
	return 0, "", "", false
}

// writeAuthError 是适配方法的出口：拒绝在这里写响应，故障交给身份域错误映射
// （未知错误 503，原文只进日志）。
//
// 不在这里判账号状态：状态口径是 Authorizer 的接口保证，多判一次就是第二份事实源。
func (h *Handler) writeAuthError(w http.ResponseWriter, err error, forbidden string) {
	if status, code, message, ok := authRejection(err, forbidden); ok {
		writeError(w, status, code, message)
		return
	}
	h.writeIdentityError(w, err)
}

// demoActor 把已授权的调用者折成作品域自己的 Actor。全仓只在这里组装一次：
// 两个域的字段集不同（作品域还要 users.id，时间线留痕与审计留痕的主键不是同一个），
// 手拼的地方越多，漏掉某一列的那一处越晚被发现——而它表现为「留痕里的 actor 是 0」。
func demoActor(a identity.Actor) demo.Actor {
	return demo.Actor{AccountID: a.AccountID, UserID: a.UserID, Role: a.Role}
}

// requireDemoActor 是「要登录 + 一个作品域/模型域权限键」的 HTTP 入口：判定与
// 401/403/503 映射完全交给 requireActorPermission，成功后只多一次边界组装。
// 失败时已经写好响应。
func (h *Handler) requireDemoActor(ctx context.Context, w http.ResponseWriter, r *http.Request, permissionKey, forbidden string) (demo.Actor, bool) {
	actor, ok := h.requireActorPermission(ctx, w, r, permissionKey, forbidden)
	if !ok {
		return demo.Actor{}, false
	}
	return demoActor(actor), true
}

// demoActorForPermission 是同一个判定的「只查不写」版本：给自带错误链的调用点
// （发布、裁决）与要把错误写进**逐条结果**的调用方（批量导入）用——那里不能写响应，
// 否则一条的失败会变成整批的 401/403，逐条错误就丢了。
//
// 四类结果与 requireDemoActor 逐项同一口径：未接线 → errNotWired（**先于**读会话，
// 没接线不该有任何「看起来像登录失败」的响应）；未登录 → identity.ErrUnauthorized；
// 封禁 → identity.ErrAccountBanned；无权限 → identity.ErrForbidden。差别只在
// 「谁来写响应」：503 的中文沿用各调用链改造前的原话，拒绝的四类仍取 authRejection
// 那一份词，所以两条路不会各说各话。
func (h *Handler) demoActorForPermission(ctx context.Context, r *http.Request, permissionKey string) (demo.Actor, error) {
	if h.authorizer == nil {
		return demo.Actor{}, errNotWired
	}
	actor, err := h.authorizer.RequirePermission(ctx, readSessionCookie(r), permissionKey)
	if err != nil {
		return demo.Actor{}, err
	}
	return demoActor(actor), nil
}

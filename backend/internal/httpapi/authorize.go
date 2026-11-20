package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// errAuthNotWired 是「会话鉴权没接线」的日志原文，必须与改造前各 handler 里那句一致：
// 它只进日志，响应体由 unavailable 统一给。写成同一个值，排障时不会因为文案不同
// 而误以为是两条不同的故障。
var errAuthNotWired = errors.New("database not configured")

// requireActor 是「只要登录」的数据端点的入口：接线检查 → 读会话 cookie → Authorizer →
// 错误映射。失败时已经写好响应，调用点直接 return，不再各自判空、各自 if。
//
// 这一层只做「HTTP ↔ 领域」的翻译：谁算登录、封禁与暂停怎么处理属于身份域的
// Authorizer，cookie 怎么读属于传输层。业务判定不再出现在 handler 的 if 里。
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

// requireActorPermission 是「要登录 + 一个权限键」的入口，给带权限门的端点用
// （下一批迁移的调用方）。顺序与 requireActor 相同，只在 Authorizer 那一步多一个
// 权限键。forbidden 是「无权限」时写给读者的中文：同一类 403，治理端与作者端的
// 说法不同，文案由调用点决定，领域不产生中文。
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

// writeAuthError 把 Authorizer 的拒绝翻成 HTTP：
//   - 未登录 → 401「请先登录」。**不区分原因**：区分了等于给攻击者一个免费的会话探测器；
//   - 封禁 → 403，文案走身份域既有的映射（「账号已被封禁」），与 /me 同一句话；
//   - 无权限 → 403，文案由调用点传入；
//   - 其余（读会话/查权限本身失败）→ 交给身份域错误映射：未知错误 503，原文只进日志。
//
// 不在这里判账号状态：状态口径是 Authorizer 的接口保证，多判一次就是第二份事实源。
func (h *Handler) writeAuthError(w http.ResponseWriter, err error, forbidden string) {
	switch {
	case errors.Is(err, identity.ErrUnauthorized):
		writeSessionRequired(w)
	case errors.Is(err, identity.ErrAccountBanned):
		h.writeIdentityError(w, err)
	case errors.Is(err, identity.ErrForbidden):
		// 正常路径上 forbidden 由 requireActorPermission 传进来；requireActor 那边理论上
		// 收不到这个错误，真收就说明领域契约变了——给一句兜底，不把空文案发出去。
		if forbidden == "" {
			forbidden = "没有权限"
		}
		writeError(w, http.StatusForbidden, api.Forbidden, forbidden)
	default:
		h.writeIdentityError(w, err)
	}
}

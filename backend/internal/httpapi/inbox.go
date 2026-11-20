package httpapi

import (
	"context"
	"net/http"
	"time"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// reportHandlePermission 是「处置举报」的权限键。它暂时没有归属域：举报随论坛一起外置，
// 报告域现在不存在（`report.handle` 仍是 permissions 表里的一行、由 moderator 绑定，
// 种子见 db/schema/20-governance.sql）。所以这里留一个本文件私有的常量，而不是为它
// 虚构一个域——等报告域重新落地时把它搬过去，这条注释跟着删。
const reportHandlePermission = "report.handle"

// inboxPermissions 是「能看管理端收件箱」的权限集合：任意一项即可。
//
// 不按角色判：角色是权限的容器，判角色会让「给某个角色加一项权限」还要回来改这里。
var inboxPermissions = []string{demo.PermReview, reportHandlePermission, identity.PermSettingWrite}

// GetAdminInbox 对应 GET /api/v1/admin/inbox。
//
// 只回三个计数，不拼混合待办表：三种东西的处理动作完全不同（裁决 / 处置 / 等后台清理），
// 混在一张表里最后一定要靠前端再拆开，而拆的时候没有任何东西保证拆对了。
func (h *Handler) GetAdminInbox(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	// 会话门与其余治理端点同一套判定：未登录 401、封禁 403、未接线 503。
	actor, ok := h.requireActor(ctx, w, r)
	if !ok {
		return
	}

	// 「任意一项即可」只能由调用点表达：Authorizer 每次只回答一个键，它不认识
	// 「权限集合」这种概念，也不该认识——收件箱是唯一需要它的地方。
	allowed := false
	for _, key := range inboxPermissions {
		granted, err := h.authorizer.Check(ctx, actor.Sub, key)
		if err != nil {
			// 查权限失败不是「没权限」：503 而不是 403，并且走与其它门同一份映射。
			h.writeIdentityError(w, err)
			return
		}
		if granted {
			allowed = true
			break
		}
	}
	if !allowed {
		writeError(w, http.StatusForbidden, api.Forbidden, "没有管理权限")
		return
	}

	pendingReviews, err := h.queries.CountPendingDemoReviews(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	openReports, err := h.queries.CountOpenReports(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	pendingGc, err := h.queries.CountPendingGc(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}

	writeJSON(w, http.StatusOK, api.InboxSummary{
		PendingReviews: int(pendingReviews),
		OpenReports:    int(openReports),
		PendingGc:      int(pendingGc),
		GeneratedAt:    time.Now().UTC(),
	})
}

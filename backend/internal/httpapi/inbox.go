package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// inboxPermissions 是「能看管理端收件箱」的权限集合：任意一项即可。
//
// 不按角色判：角色是权限的容器，判角色会让「给某个角色加一项权限」还要回来改这里。
var inboxPermissions = []string{"demo.review", "report.handle", "setting.write"}

// GetAdminInbox 对应 GET /api/v1/admin/inbox。
//
// 只回三个计数，不拼混合待办表：三种东西的处理动作完全不同（裁决 / 处置 / 等后台清理），
// 混在一张表里最后一定要靠前端再拆开，而拆的时候没有任何东西保证拆对了。
func (h *Handler) GetAdminInbox(w http.ResponseWriter, r *http.Request) {
	if h.identity == nil || h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	account, err := h.identity.Me(ctx, readSessionCookie(r))
	if err != nil {
		if errors.Is(err, identity.ErrUnauthorized) {
			writeSessionRequired(w)
			return
		}
		h.writeIdentityError(w, err)
		return
	}

	allowed := false
	for _, key := range inboxPermissions {
		ok, err := h.queries.HasPermission(ctx, store.HasPermissionParams{
			Sub:           account.Sub,
			PermissionKey: key,
		})
		if err != nil {
			unavailable(w, err)
			return
		}
		if ok {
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

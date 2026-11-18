package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// adminUserOf 把一条账号行折成响应体。列表与两个动作共用一份：三处各写一遍字段映射，
// 迟早有一处忘了把 email 的空值变成 null。
func adminUserOf(sub, username, displayName string, email pgtype.Text, role, status string, level int16, createdAt pgtype.Timestamptz) api.AdminUser {
	user := api.AdminUser{
		Sub:         sub,
		Username:    username,
		DisplayName: displayName,
		Role:        role,
		Status:      status,
		Level:       int(level),
		CreatedAt:   createdAt.Time,
	}
	if email.Valid {
		value := email.String
		user.Email = &value
	}
	return user
}

// 管理端账号列表（user.read）。
//
// # 为什么邮箱可以是 null
//
// 主邮箱行缺失的账号仍然要出现在列表里。管理端要的是「这个人存在」，不是
// 「这个人有邮箱」；把他藏掉，等于让运维在别处查不到他。
//
// # 为什么 q 要转义
//
// 与作品搜索同一套 likeEscaper：搜 % 想找的是带百分号的人，不是全部账号。
func (h *Handler) ListAdminUsers(w http.ResponseWriter, r *http.Request, params api.ListAdminUsersParams) {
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

	allowed, err := h.queries.HasPermission(ctx, store.HasPermissionParams{
		Sub:           account.Sub,
		PermissionKey: "user.read",
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	if !allowed {
		writeError(w, http.StatusForbidden, api.Forbidden, "没有查看账号的权限")
		return
	}

	page, pageSize, ok := paginate(w, params.Page, params.PageSize)
	if !ok {
		return
	}

	q := ""
	if params.Q != nil {
		q = strings.TrimSpace(*params.Q)
		if len([]rune(q)) > maxSearchLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "搜索词太长了")
			return
		}
		if q != "" {
			q = "%" + likeEscaper.Replace(strings.ToLower(q)) + "%"
		}
	}

	status := ""
	if params.Status != nil {
		status = *params.Status
	}
	role := ""
	if params.Role != nil {
		role = *params.Role
	}

	total, err := h.queries.CountAdminUsers(ctx, store.CountAdminUsersParams{
		Q:      q,
		Status: status,
		Role:   role,
	})
	if err != nil {
		unavailable(w, err)
		return
	}

	rows, err := h.queries.ListAdminUsers(ctx, store.ListAdminUsersParams{
		Q:         q,
		Status:    status,
		Role:      role,
		RowLimit:  int32(pageSize),
		RowOffset: int32((page - 1) * pageSize),
	})
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.AdminUser, 0, len(rows))
	for _, row := range rows {
		items = append(items, adminUserOf(row.Sub, row.Username, row.DisplayName, row.Email, row.Role, row.Status, row.Level, row.CreatedAt))
	}

	writeJSON(w, http.StatusOK, api.AdminUserList{
		Items:    items,
		Page:     page,
		PageSize: pageSize,
		Total:    int(total),
	})
}

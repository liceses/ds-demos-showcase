package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 管理端对账号的两种动作：改角色、改状态。
//
// # 两条硬约束（两个动作都适用）
//
// 1. **不能改自己**：摘掉自己的 admin 之后，可能再没有人能改回来。
// 2. **不能撤掉/封掉最后一个 active 管理员**：系统里必须始终至少有一个能进管理端的人。
//
// 这两条不是「产品偏好」，是把自己锁在门外的具体路径；放在 handler 里判，
// 因为它们需要读库（数一数还有几个管理员），而 SQL 的 CHECK 做不到跨行断言。
//
// # 为什么封禁要吊销会话
//
// 封禁只改 accounts.status 的话，已经登着的人下一次请求仍然带着有效会话，
// Cookie 要等过期才失效。封禁不生效到画面上，等于没封。

func (h *Handler) SetAdminUserRole(w http.ResponseWriter, r *http.Request, sub string) {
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
		PermissionKey: "user.role",
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	if !allowed {
		writeError(w, http.StatusForbidden, api.Forbidden, "没有改角色的权限")
		return
	}

	var body api.AccountRoleRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}

	exists, err := h.queries.RoleExists(ctx, body.Role)
	if err != nil {
		unavailable(w, err)
		return
	}
	if !exists {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "没有这个角色")
		return
	}

	target, err := h.queries.GetAdminUserBySub(ctx, sub)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这个账号")
			return
		}
		unavailable(w, err)
		return
	}
	if target.Sub == account.Sub {
		writeError(w, http.StatusConflict, api.Conflict, "不能改自己的角色")
		return
	}
	if target.Role == "admin" && body.Role != "admin" && target.Status == "active" {
		admins, err := h.queries.CountActiveAdmins(ctx)
		if err != nil {
			unavailable(w, err)
			return
		}
		if admins <= 1 {
			writeError(w, http.StatusConflict, api.Conflict, "至少要留一个管理员")
			return
		}
	}

	if err := h.queries.SetAccountRole(ctx, store.SetAccountRoleParams{ID: target.ID, Role: body.Role}); err != nil {
		unavailable(w, err)
		return
	}
	if problem := h.writeAccountAudit(ctx, account, target.ID, "role_set",
		map[string]string{"role": target.Role}, map[string]string{"role": body.Role}, ""); problem != "" {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, problem)
		return
	}

	updated, err := h.queries.GetAdminUserBySub(ctx, sub)
	if err != nil {
		unavailable(w, err)
		return
	}
	writeJSON(w, http.StatusOK, adminUserOf(updated.Sub, updated.Username, updated.DisplayName, updated.Email, updated.Role, updated.Status, updated.Level, updated.CreatedAt))
}

func (h *Handler) SetAdminUserStatus(w http.ResponseWriter, r *http.Request, sub string) {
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
		PermissionKey: "user.status",
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	if !allowed {
		writeError(w, http.StatusForbidden, api.Forbidden, "没有改账号状态的权限")
		return
	}

	var body api.AccountStatusRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	switch body.Status {
	case "active", "suspended", "banned":
	default:
		// pending 是注册流程的一步，deleted 走注销流程，都不是管理端能直接设的。
		writeError(w, http.StatusBadRequest, api.InvalidParam, "只能设成 active / suspended / banned")
		return
	}

	target, err := h.queries.GetAdminUserBySub(ctx, sub)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这个账号")
			return
		}
		unavailable(w, err)
		return
	}
	if target.Sub == account.Sub {
		writeError(w, http.StatusConflict, api.Conflict, "不能改自己的状态")
		return
	}

	switch body.Status {
	case "suspended":
		if target.Status != "active" {
			writeError(w, http.StatusConflict, api.Conflict, "只有正常状态才能暂停")
			return
		}
	case "active":
		if target.Status != "suspended" && target.Status != "banned" {
			writeError(w, http.StatusConflict, api.Conflict, "这个账号不需要恢复")
			return
		}
	case "banned":
		if target.Status == "banned" {
			writeError(w, http.StatusConflict, api.Conflict, "账号已经是封禁状态")
			return
		}
	}

	if target.Role == "admin" && target.Status == "active" && body.Status != "active" {
		admins, err := h.queries.CountActiveAdmins(ctx)
		if err != nil {
			unavailable(w, err)
			return
		}
		if admins <= 1 {
			writeError(w, http.StatusConflict, api.Conflict, "至少要留一个管理员")
			return
		}
	}

	if err := h.queries.UpdateAccountStatusByID(ctx, store.UpdateAccountStatusByIDParams{
		ID:     target.ID,
		Status: body.Status,
	}); err != nil {
		unavailable(w, err)
		return
	}
	if body.Status != "active" {
		if err := h.queries.RevokeAccountSessions(ctx, target.Sub); err != nil {
			unavailable(w, err)
			return
		}
	}
	if problem := h.writeAccountAudit(ctx, account, target.ID, "status_set",
		map[string]string{"status": target.Status}, map[string]string{"status": body.Status}, ""); problem != "" {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, problem)
		return
	}

	updated, err := h.queries.GetAdminUserBySub(ctx, sub)
	if err != nil {
		unavailable(w, err)
		return
	}
	writeJSON(w, http.StatusOK, adminUserOf(updated.Sub, updated.Username, updated.DisplayName, updated.Email, updated.Role, updated.Status, updated.Level, updated.CreatedAt))
}

// writeAccountAudit 写一条账号审计。返回非空字符串表示失败（已写日志，调用方给 503）。
//
// 审计失败时动作**不回滚**：账号已经改了，审计是事后证据；把已生效的动作报成失败，
// 会让操作员重做一次。这里的取舍是「宁可缺一条审计，也不要重复执行」。
func (h *Handler) writeAccountAudit(ctx context.Context, actor identity.Account, entityID int64, action string, before, after any, reason string) string {
	beforeJSON, err := json.Marshal(before)
	if err != nil {
		return "审计写入失败"
	}
	afterJSON, err := json.Marshal(after)
	if err != nil {
		return "审计写入失败"
	}
	if err := h.queries.InsertAuditLog(ctx, store.InsertAuditLogParams{
		EntityType: "account",
		ActorID:    pgtype.Int8{Int64: actor.ID, Valid: true},
		ActorRole:  actor.Role,
		Action:     action,
		EntityID:   entityID,
		Before:     beforeJSON,
		After:      afterJSON,
		Reason:     reason,
	}); err != nil {
		return "审计写入失败"
	}
	return ""
}

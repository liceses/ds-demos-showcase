package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 审计列表与单条（audit.read）。
//
// # 为什么列表不带 before / after
//
// 两列可能很大（一张作品的全部字段快照），50 行会把响应撑成几 MB，而列表的用途是
// 「找到那一条」。要点开才知道改了什么。
const maxAuditFilterLen = 64

func (h *Handler) ListAuditLog(w http.ResponseWriter, r *http.Request, params api.ListAuditLogParams) {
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
		PermissionKey: "audit.read",
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	if !allowed {
		writeError(w, http.StatusForbidden, api.Forbidden, "没有读审计的权限")
		return
	}

	page, pageSize, ok := paginate(w, params.Page, params.PageSize)
	if !ok {
		return
	}

	action := ""
	if params.Action != nil {
		action = strings.TrimSpace(*params.Action)
		if len([]rune(action)) > maxAuditFilterLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "动作名太长了")
			return
		}
	}
	entityType := ""
	if params.EntityType != nil {
		entityType = strings.TrimSpace(*params.EntityType)
		if len([]rune(entityType)) > maxAuditFilterLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "实体类型太长了")
			return
		}
	}

	total, err := h.queries.CountAuditLog(ctx, store.CountAuditLogParams{Action: action, EntityType: entityType})
	if err != nil {
		unavailable(w, err)
		return
	}
	rows, err := h.queries.ListAuditLog(ctx, store.ListAuditLogParams{
		Action:     action,
		EntityType: entityType,
		RowLimit:   int32(pageSize),
		RowOffset:  int32((page - 1) * pageSize),
	})
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.AuditEntry, 0, len(rows))
	for _, row := range rows {
		items = append(items, auditEntryOf(row))
	}
	writeJSON(w, http.StatusOK, api.AuditList{Items: items, Page: page, PageSize: pageSize, Total: int(total)})
}

func (h *Handler) GetAuditLog(w http.ResponseWriter, r *http.Request, id int64) {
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
		PermissionKey: "audit.read",
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	if !allowed {
		writeError(w, http.StatusForbidden, api.Forbidden, "没有读审计的权限")
		return
	}

	row, err := h.queries.GetAuditLog(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这条审计")
			return
		}
		unavailable(w, err)
		return
	}

	detail := api.AuditEntryDetail{
		Id:         row.ID,
		ActorType:  row.ActorType,
		ActorRole:  row.ActorRole,
		Action:     row.Action,
		EntityType: row.EntityType,
		EntityId:   row.EntityID,
		Before:     decodeSnapshot(row.Before),
		After:      decodeSnapshot(row.After),
		Reason:     row.Reason,
		CreatedAt:  row.CreatedAt.Time,
	}
	if row.ActorID.Valid {
		actor := row.ActorID.Int64
		detail.ActorId = &actor
	}
	writeJSON(w, http.StatusOK, detail)
}

func auditEntryOf(row store.ListAuditLogRow) api.AuditEntry {
	entry := api.AuditEntry{
		Id:         row.ID,
		ActorType:  row.ActorType,
		ActorRole:  row.ActorRole,
		Action:     row.Action,
		EntityType: row.EntityType,
		EntityId:   row.EntityID,
		Reason:     row.Reason,
		CreatedAt:  row.CreatedAt.Time,
	}
	if row.ActorID.Valid {
		actor := row.ActorID.Int64
		entry.ActorId = &actor
	}
	return entry
}

// decodeSnapshot 把 jsonb 解成 interface{}。空的 jsonb 与 SQL NULL 都返回 nil：
// 对读者来说「没有快照」只有一种意思。
func decodeSnapshot(raw []byte) any {
	if len(raw) == 0 {
		return nil
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil
	}
	return value
}

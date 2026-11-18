package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 站内通知（NTF）。
//
// # 为什么未读数来自另一条查询
//
// 「全部未读」与本页条目是两件事：分页只影响 items。一条查询同时算 total 与 unread
// （count(*) FILTER），避免两次查询之间出现不一致。
//
// # 为什么标已读用 PATCH 而不是 POST /read
//
// 它改的是这条通知的一个字段；同一条路径既能标已读也能标未读，前端不必记两个地址。
func (h *Handler) ListMyNotifications(w http.ResponseWriter, r *http.Request, params api.ListMyNotificationsParams) {
	if h.identity == nil || h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	account, ok := h.requireSession(ctx, w, r)
	if !ok {
		return
	}
	page, pageSize, ok := paginate(w, params.Page, params.PageSize)
	if !ok {
		return
	}

	counts, err := h.queries.CountMyNotifications(ctx, account.ID)
	if err != nil {
		unavailable(w, err)
		return
	}
	rows, err := h.queries.ListMyNotifications(ctx, store.ListMyNotificationsParams{
		AccountID: account.ID,
		RowLimit:  int32(pageSize),
		RowOffset: int32((page - 1) * pageSize),
	})
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.Notification, 0, len(rows))
	for _, row := range rows {
		item := api.Notification{
			Id:        row.ID,
			Kind:      row.Kind,
			Title:     row.Title,
			Body:      row.Body,
			LinkUrl:   row.LinkUrl,
			CreatedAt: row.CreatedAt.Time,
		}
		if row.ReadAt.Valid {
			readAt := row.ReadAt.Time
			item.ReadAt = &readAt
		}
		items = append(items, item)
	}

	writeJSON(w, http.StatusOK, api.NotificationList{
		Items:       items,
		Page:        page,
		PageSize:    pageSize,
		Total:       int(counts.Total),
		UnreadCount: int(counts.Unread),
	})
}

func (h *Handler) MarkNotificationRead(w http.ResponseWriter, r *http.Request, id int64) {
	if h.identity == nil || h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	account, ok := h.requireSession(ctx, w, r)
	if !ok {
		return
	}

	var body api.MarkNotificationRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}

	var affected int64
	var err error
	if body.Read {
		affected, err = h.queries.MarkNotificationRead(ctx, store.MarkNotificationReadParams{ID: id, AccountID: account.ID})
	} else {
		affected, err = h.queries.MarkNotificationUnread(ctx, store.MarkNotificationUnreadParams{ID: id, AccountID: account.ID})
	}
	if err != nil {
		unavailable(w, err)
		return
	}
	if affected == 0 {
		// 0 行有两种意思：已经是目标状态（幂等），或不是你的 / 不存在。
		owned, err := h.queries.CountMyNotificationByID(ctx, store.CountMyNotificationByIDParams{ID: id, AccountID: account.ID})
		if err != nil {
			unavailable(w, err)
			return
		}
		if owned == 0 {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这条通知")
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) MarkAllNotificationsRead(w http.ResponseWriter, r *http.Request) {
	if h.identity == nil || h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	account, ok := h.requireSession(ctx, w, r)
	if !ok {
		return
	}
	if _, err := h.queries.MarkAllNotificationsRead(ctx, account.ID); err != nil {
		unavailable(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

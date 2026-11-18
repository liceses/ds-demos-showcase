package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 浏览历史（SET-007 / SET-008）。
//
// # 为什么按作品聚合
//
// demo_views 的键是「人 · 作品 · 日期」，一天看三次会留一行、隔天再看会再留一行。
// 历史页要回答的是「我看过哪些」，不是「我看了多少次」，所以按作品分组取最近一次。
//
// # 为什么只列现在还能打开的作品
//
// 与公开列表同一套可见性条件。历史里给一条点进去 404 的链接，比不显示更糟；
// 但 demo_views 行不删——「看过」是事实，只是不该再引导人去点。
func (h *Handler) ListMyHistory(w http.ResponseWriter, r *http.Request, params api.ListMyHistoryParams) {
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

	page, pageSize, ok := paginate(w, params.Page, params.PageSize)
	if !ok {
		return
	}

	// 登录用户的 viewer_key 是 user:<accounts.id>（与评分、去重同一套口径），
	// 所以这里不传 IP —— 传了也不会进这个键。
	viewerKey := h.identity.ViewerKey(account.ID, "")

	total, err := h.queries.CountMyHistory(ctx, viewerKey)
	if err != nil {
		unavailable(w, err)
		return
	}

	rows, err := h.queries.ListMyHistory(ctx, store.ListMyHistoryParams{
		ViewerKey: viewerKey,
		RowOffset: int32((page - 1) * pageSize),
		RowLimit:  int32(pageSize),
	})
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.HistoryEntry, 0, len(rows))
	for _, row := range rows {
		items = append(items, api.HistoryEntry{
			Slug:     row.Slug,
			Title:    textPtr(row.Title),
			CoverUrl: textPtr(row.CoverUrl),
			ViewedAt: row.ViewedAt.Time,
		})
	}

	writeJSON(w, http.StatusOK, api.HistoryList{
		Items:    items,
		Page:     page,
		PageSize: pageSize,
		Total:    int(total),
	})
}

// historyRecordingEnabled 读 history.record 偏好（注册表里唯一一处默认值 true）。
//
// 没存过值行返回 true（注册表默认）；读失败也返回 true：
// 一次数据库抖动不该把用户的浏览记成「关掉了」——少记一条补不回来，
// 多记一条只是多一行，而且用户随时可以在设置里关掉。
func (h *Handler) historyRecordingEnabled(ctx context.Context, accountID int64) bool {
	if h.queries == nil || accountID <= 0 {
		return true
	}
	raw, err := h.queries.GetUserPreferenceValue(ctx, store.GetUserPreferenceValueParams{
		AccountID: accountID,
		Key:       "history.record",
	})
	if err != nil {
		return true
	}
	var enabled bool
	if err := json.Unmarshal(raw, &enabled); err != nil {
		return true
	}
	return enabled
}

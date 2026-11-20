package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 精选池（demo.featured）。
//
// # 为什么挂在渠道行上
//
// demo_channels 是「这件作品在哪个渠道、可见性如何」的行。精选是渠道级的事实
// （同一件作品在站内上架渠道精选，不意味着它在别处也精选），所以 featured /
// featured_order 长在那里，而不是 demos 上再加两列。
//
// # 为什么没有上架渠道是 400
//
// 「还没发布」不是错误配置：没有上架渠道就没有精选位可挂。400 说的是
// 「这件作品现在不能进精选」，不是「你路径写错了」。
func (h *Handler) ListFeatured(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	if _, ok := h.requireFeatured(ctx, w, r); !ok {
		return
	}
	rows, err := h.queries.ListFeaturedDemos(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	items := make([]api.FeaturedItem, 0, len(rows))
	for _, row := range rows {
		items = append(items, api.FeaturedItem{
			Slug:          row.Slug,
			Title:         textPtr(row.Title),
			Channel:       row.Channel,
			FeaturedOrder: intOrNil(row.FeaturedOrder),
			CuratedBy:     int64OrNil(row.CuratedBy),
		})
	}
	writeJSON(w, http.StatusOK, api.FeaturedList{Items: items})
}

func (h *Handler) SetDemoFeatured(w http.ResponseWriter, r *http.Request, slug string) {
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	actor, ok := h.requireFeatured(ctx, w, r)
	if !ok {
		return
	}

	var body api.SetFeaturedRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	if body.Order != nil && *body.Order < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "顺序至少是 1")
		return
	}

	channel, err := h.queries.GetListedChannelForSlug(ctx, slug)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			exists, err := h.queries.DemoExistsBySlug(ctx, slug)
			if err != nil {
				unavailable(w, err)
				return
			}
			if !exists {
				writeError(w, http.StatusNotFound, api.NotFound, "没有这件作品")
				return
			}
			writeError(w, http.StatusBadRequest, api.InvalidParam, "这件作品还没有上架渠道")
			return
		}
		unavailable(w, err)
		return
	}

	var order pgtype.Int4
	var orderValue *int
	if body.Featured {
		if body.Order != nil {
			order = pgtype.Int4{Int32: int32(*body.Order), Valid: true}
		} else {
			maxOrder, err := h.queries.MaxFeaturedOrder(ctx)
			if err != nil {
				unavailable(w, err)
				return
			}
			order = pgtype.Int4{Int32: int32(maxOrder) + 1, Valid: true}
		}
		value := int(order.Int32)
		orderValue = &value
	}

	if err := h.queries.SetChannelFeatured(ctx, store.SetChannelFeaturedParams{
		ID:            channel.ID,
		Featured:      body.Featured,
		FeaturedOrder: order,
		CuratedBy:     pgtype.Int8{Int64: actor.AccountID, Valid: true},
	}); err != nil {
		unavailable(w, err)
		return
	}

	// 审计动作按实际发生的事分三种：进精选 / 出精选 / 只调顺序。
	action := "featured_order"
	switch {
	case body.Featured && !channel.Featured:
		action = "featured_add"
	case !body.Featured && channel.Featured:
		action = "featured_remove"
	}
	beforeJSON, _ := json.Marshal(map[string]any{
		"featured": channel.Featured,
		"order":    intOrNil(channel.FeaturedOrder),
	})
	afterJSON, _ := json.Marshal(map[string]any{
		"featured": body.Featured,
		"order":    orderValue,
	})
	if err := h.queries.InsertAuditLog(ctx, store.InsertAuditLogParams{
		ActorID:    pgtype.Int8{Int64: actor.AccountID, Valid: true},
		ActorRole:  actor.Role,
		Action:     action,
		EntityType: "demo",
		EntityID:   channel.DemoID,
		Before:     beforeJSON,
		After:      afterJSON,
		Reason:     "",
	}); err != nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	item := api.FeaturedItem{
		Slug:          slug,
		Title:         textPtr(channel.Title),
		Channel:       channel.Channel,
		FeaturedOrder: orderValue,
		CuratedBy:     &actor.AccountID,
	}
	if !body.Featured {
		item.CuratedBy = nil
	}
	writeJSON(w, http.StatusOK, item)
}

// requireFeatured 校验会话与 demo.featured。失败时已写好响应。
//
// 接线检查、会话读取、权限查询与 401/403/503 的映射全部走适配层：这里只剩
// 「用哪个权限键、无权限说什么」两件事。
func (h *Handler) requireFeatured(ctx context.Context, w http.ResponseWriter, r *http.Request) (demo.Actor, bool) {
	return h.requireDemoActor(ctx, w, r, demo.PermFeatured, "没有精选的权限")
}

func intOrNil(value pgtype.Int4) *int {
	if !value.Valid {
		return nil
	}
	result := int(value.Int32)
	return &result
}

func int64OrNil(value pgtype.Int8) *int64 {
	if !value.Valid {
		return nil
	}
	result := value.Int64
	return &result
}

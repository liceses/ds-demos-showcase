package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 分类词表的管理端读写（classification.edit）。
//
// # 为什么只改展示层
//
// label / description / sort 是「显示成什么」。slug 是筛选参数与分类页地址的一部分——
// 改它等于让已发出的链接指向别处；停用（deprecated）也不在这里，引用数不为 0 时停用
// 会让作品指向一个打不开的分类。这两件事都需要带重定向与迁移的动作，不是这个端点顺手能做的。
const (
	maxClassificationLabelLen = 40
	maxClassificationDescLen  = 500
)

func (h *Handler) ListAdminClassifications(w http.ResponseWriter, r *http.Request, params api.ListAdminClassificationsParams) {
	if h.identity == nil || h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	if _, ok := h.requireClassificationEdit(ctx, w, r); !ok {
		return
	}

	dimension := ""
	if params.Dimension != nil {
		dimension = string(*params.Dimension)
		if !validClassificationDimension(dimension) {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "维度只有 genre / technique / subject")
			return
		}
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

	page, pageSize, ok := paginate(w, params.Page, params.PageSize)
	if !ok {
		return
	}

	total, err := h.queries.CountAdminClassifications(ctx, store.CountAdminClassificationsParams{
		Dimension: dimension,
		Q:         q,
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	rows, err := h.queries.ListAdminClassifications(ctx, store.ListAdminClassificationsParams{
		Dimension: dimension,
		Q:         q,
		RowLimit:  int32(pageSize),
		RowOffset: int32((page - 1) * pageSize),
	})
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.AdminClassification, 0, len(rows))
	for _, row := range rows {
		items = append(items, adminClassificationOf(row.ID, row.Dimension, row.Slug, row.Label, row.Description, row.Sort, row.Status, row.DemoCount))
	}
	writeJSON(w, http.StatusOK, api.AdminClassificationList{Items: items, Page: page, PageSize: pageSize, Total: int(total)})
}

func (h *Handler) UpdateAdminClassification(w http.ResponseWriter, r *http.Request, id int64) {
	if h.identity == nil || h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	account, ok := h.requireClassificationEdit(ctx, w, r)
	if !ok {
		return
	}

	var body api.UpdateClassificationRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	if body.Label == nil && body.Description == nil && body.Sort == nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "至少要改一项")
		return
	}

	current, err := h.queries.GetAdminClassification(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这个分类项")
			return
		}
		unavailable(w, err)
		return
	}

	label := current.Label
	if body.Label != nil {
		label = strings.TrimSpace(*body.Label)
		if label == "" || len([]rune(label)) > maxClassificationLabelLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "label 要有内容且不超过 40 个字")
			return
		}
	}
	description := current.Description
	if body.Description != nil {
		description = strings.TrimSpace(*body.Description)
		if len([]rune(description)) > maxClassificationDescLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "description 最多 500 个字")
			return
		}
	}
	sort := current.Sort
	if body.Sort != nil {
		sort = int32(*body.Sort)
	}

	if err := h.queries.UpdateClassification(ctx, store.UpdateClassificationParams{
		ID:          current.ID,
		Label:       label,
		Description: description,
		Sort:        sort,
	}); err != nil {
		unavailable(w, err)
		return
	}

	beforeJSON, _ := json.Marshal(map[string]any{"label": current.Label, "description": current.Description, "sort": current.Sort})
	afterJSON, _ := json.Marshal(map[string]any{"label": label, "description": description, "sort": sort})
	if err := h.queries.InsertEntityAuditLog(ctx, store.InsertEntityAuditLogParams{
		ActorID:    pgtype.Int8{Int64: account.ID, Valid: true},
		ActorRole:  account.Role,
		Action:     "update",
		EntityType: "classification",
		EntityID:   current.ID,
		Before:     beforeJSON,
		After:      afterJSON,
		Reason:     "",
	}); err != nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	updated, err := h.queries.GetAdminClassification(ctx, id)
	if err != nil {
		unavailable(w, err)
		return
	}
	writeJSON(w, http.StatusOK, adminClassificationOf(updated.ID, updated.Dimension, updated.Slug, updated.Label, updated.Description, updated.Sort, updated.Status, updated.DemoCount))
}

func adminClassificationOf(id int64, dimension, slug, label, description string, sort int32, status string, demoCount int64) api.AdminClassification {
	return api.AdminClassification{
		Id:          id,
		Dimension:   dimension,
		Slug:        slug,
		Label:       label,
		Description: description,
		Sort:        int(sort),
		Status:      status,
		DemoCount:   int(demoCount),
	}
}

func validClassificationDimension(dimension string) bool {
	return dimension == "genre" || dimension == "technique" || dimension == "subject"
}

// requireClassificationEdit 校验会话与 classification.edit。失败时已写好响应。
func (h *Handler) requireClassificationEdit(ctx context.Context, w http.ResponseWriter, r *http.Request) (identity.Account, bool) {
	account, err := h.identity.Me(ctx, readSessionCookie(r))
	if err != nil {
		if errors.Is(err, identity.ErrUnauthorized) {
			writeSessionRequired(w)
			return account, false
		}
		h.writeIdentityError(w, err)
		return account, false
	}
	allowed, err := h.queries.HasPermission(ctx, store.HasPermissionParams{
		Sub:           account.Sub,
		PermissionKey: "classification.edit",
	})
	if err != nil {
		unavailable(w, err)
		return account, false
	}
	if !allowed {
		writeError(w, http.StatusForbidden, api.Forbidden, "没有改分类词表的权限")
		return account, false
	}
	return account, true
}

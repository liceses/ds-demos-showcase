package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 收藏夹（COL-001 / COL-002）。
//
// # 为什么别人的夹子一律 404
//
// 「不是你的」与「不存在」对调用方是同一件事：收藏夹是私人物品，区分两者只会告诉
// 攻击者哪些 id 存在。SQL 里 WHERE account_id = 我自己 就是这个意思。
//
// # 为什么默认夹不能删
//
// 它是「第一次收藏」的落点。删掉之后再收藏要重建一个同形状的夹子——多一条路径，
// 多一处可能长出两个默认夹的地方。
const (
	maxCollectionNameLen = 40
	maxCollectionDescLen = 200
)

// requireSession 读会话。失败时已写好响应。
func (h *Handler) requireSession(ctx context.Context, w http.ResponseWriter, r *http.Request) (identity.Account, bool) {
	account, err := h.identity.Me(ctx, readSessionCookie(r))
	if err != nil {
		if errors.Is(err, identity.ErrUnauthorized) {
			writeSessionRequired(w)
			return account, false
		}
		h.writeIdentityError(w, err)
		return account, false
	}
	return account, true
}

func collectionOf(row store.ListMyCollectionsRow) api.Collection {
	return api.Collection{
		Id:          row.ID,
		Name:        row.Name,
		Description: row.Description,
		IsPublic:    row.IsPublic,
		IsDefault:   row.IsDefault,
		ItemCount:   int(row.ItemCount),
		CreatedAt:   row.CreatedAt.Time,
		UpdatedAt:   row.UpdatedAt.Time,
	}
}

func collectionOfGet(row store.GetMyCollectionRow) api.Collection {
	return api.Collection{
		Id:          row.ID,
		Name:        row.Name,
		Description: row.Description,
		IsPublic:    row.IsPublic,
		IsDefault:   row.IsDefault,
		ItemCount:   int(row.ItemCount),
		CreatedAt:   row.CreatedAt.Time,
		UpdatedAt:   row.UpdatedAt.Time,
	}
}

func (h *Handler) ListMyCollections(w http.ResponseWriter, r *http.Request) {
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
	rows, err := h.queries.ListMyCollections(ctx, account.ID)
	if err != nil {
		unavailable(w, err)
		return
	}
	items := make([]api.Collection, 0, len(rows))
	for _, row := range rows {
		items = append(items, collectionOf(row))
	}
	writeJSON(w, http.StatusOK, api.CollectionList{Items: items})
}

func (h *Handler) CreateCollection(w http.ResponseWriter, r *http.Request) {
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

	var body api.CreateCollectionRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || len([]rune(name)) > maxCollectionNameLen {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "夹子名要有内容且不超过 40 个字")
		return
	}
	description := ""
	if body.Description != nil {
		description = strings.TrimSpace(*body.Description)
		if len([]rune(description)) > maxCollectionDescLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "说明最多 200 个字")
			return
		}
	}
	isPublic := false
	if body.IsPublic != nil {
		isPublic = *body.IsPublic
	}

	created, err := h.queries.CreateCollection(ctx, store.CreateCollectionParams{
		AccountID:   account.ID,
		Name:        name,
		Description: description,
		IsPublic:    isPublic,
	})
	if err != nil {
		if isUniqueViolation(err) {
			writeError(w, http.StatusConflict, api.Conflict, "已经有同名的收藏夹")
			return
		}
		unavailable(w, err)
		return
	}
	row, err := h.queries.GetMyCollection(ctx, store.GetMyCollectionParams{ID: created, AccountID: account.ID})
	if err != nil {
		unavailable(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, collectionOfGet(row))
}

func (h *Handler) GetMyCollection(w http.ResponseWriter, r *http.Request, id int64) {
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
	row, err := h.queries.GetMyCollection(ctx, store.GetMyCollectionParams{ID: id, AccountID: account.ID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这个收藏夹")
			return
		}
		unavailable(w, err)
		return
	}
	writeJSON(w, http.StatusOK, collectionOfGet(row))
}

func (h *Handler) UpdateCollection(w http.ResponseWriter, r *http.Request, id int64) {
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

	var body api.UpdateCollectionRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	if body.Name == nil && body.Description == nil && body.IsPublic == nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "至少要改一项")
		return
	}

	current, err := h.queries.GetMyCollection(ctx, store.GetMyCollectionParams{ID: id, AccountID: account.ID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这个收藏夹")
			return
		}
		unavailable(w, err)
		return
	}

	name := current.Name
	if body.Name != nil {
		name = strings.TrimSpace(*body.Name)
		if name == "" || len([]rune(name)) > maxCollectionNameLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "夹子名要有内容且不超过 40 个字")
			return
		}
	}
	description := current.Description
	if body.Description != nil {
		description = strings.TrimSpace(*body.Description)
		if len([]rune(description)) > maxCollectionDescLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "说明最多 200 个字")
			return
		}
	}
	isPublic := current.IsPublic
	if body.IsPublic != nil {
		isPublic = *body.IsPublic
	}

	if err := h.queries.UpdateCollection(ctx, store.UpdateCollectionParams{
		ID:          id,
		AccountID:   account.ID,
		Name:        name,
		Description: description,
		IsPublic:    isPublic,
	}); err != nil {
		if isUniqueViolation(err) {
			writeError(w, http.StatusConflict, api.Conflict, "已经有同名的收藏夹")
			return
		}
		unavailable(w, err)
		return
	}
	updated, err := h.queries.GetMyCollection(ctx, store.GetMyCollectionParams{ID: id, AccountID: account.ID})
	if err != nil {
		unavailable(w, err)
		return
	}
	writeJSON(w, http.StatusOK, collectionOfGet(updated))
}

func (h *Handler) DeleteCollection(w http.ResponseWriter, r *http.Request, id int64) {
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

	current, err := h.queries.GetMyCollection(ctx, store.GetMyCollectionParams{ID: id, AccountID: account.ID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这个收藏夹")
			return
		}
		unavailable(w, err)
		return
	}
	if current.IsDefault {
		writeError(w, http.StatusConflict, api.Conflict, "默认收藏夹不能删")
		return
	}
	if _, err := h.queries.DeleteCollection(ctx, store.DeleteCollectionParams{ID: id, AccountID: account.ID}); err != nil {
		unavailable(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) ListCollectionItems(w http.ResponseWriter, r *http.Request, id int64) {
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
	if _, err := h.queries.GetMyCollection(ctx, store.GetMyCollectionParams{ID: id, AccountID: account.ID}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这个收藏夹")
			return
		}
		unavailable(w, err)
		return
	}
	rows, err := h.queries.ListCollectionItems(ctx, id)
	if err != nil {
		unavailable(w, err)
		return
	}
	items := make([]api.CollectionItem, 0, len(rows))
	for _, row := range rows {
		items = append(items, api.CollectionItem{
			DemoSlug: row.Slug,
			Title:    textPtr(row.Title),
			CoverUrl: textPtr(row.CoverUrl),
			AddedAt:  row.CreatedAt.Time,
		})
	}
	writeJSON(w, http.StatusOK, api.CollectionItemList{Items: items})
}

func (h *Handler) AddCollectionItem(w http.ResponseWriter, r *http.Request, id int64, slug string) {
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
	if _, err := h.queries.GetMyCollection(ctx, store.GetMyCollectionParams{ID: id, AccountID: account.ID}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这个收藏夹")
			return
		}
		unavailable(w, err)
		return
	}
	affected, err := h.queries.AddCollectionItem(ctx, store.AddCollectionItemParams{
		CollectionID: id,
		Slug:         slug,
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	if affected == 0 {
		// 0 行有两种意思：已经在夹子里（幂等），或作品不存在。
		exists, err := h.queries.DemoExistsBySlug(ctx, slug)
		if err != nil {
			unavailable(w, err)
			return
		}
		if !exists {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这件作品")
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) RemoveCollectionItem(w http.ResponseWriter, r *http.Request, id int64, slug string) {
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
	if _, err := h.queries.GetMyCollection(ctx, store.GetMyCollectionParams{ID: id, AccountID: account.ID}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这个收藏夹")
			return
		}
		unavailable(w, err)
		return
	}
	if _, err := h.queries.RemoveCollectionItem(ctx, store.RemoveCollectionItemParams{
		CollectionID: id,
		Slug:         slug,
	}); err != nil {
		unavailable(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// isUniqueViolation 判 Postgres 的 23505。名字撞了要 409，不是 503——
// 「已经有同名的收藏夹」是用户的输入问题，不是服务不可用。
func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code == "23505"
	}
	return false
}

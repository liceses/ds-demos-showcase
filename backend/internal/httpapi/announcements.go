package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 站点公告（运营动作，需要 setting.write）。
//
// # 状态只有三条边
//
// draft → published、published → archived、archived → published。「已发的退回草稿」
// 不允许：那会让「这条公告到底发过没有」出现两个答案，而历史读者只关心发过没有。
//
// # 为什么不写 audit_log
//
// audit_entity_types 里没有登记 announcement；登记它要同步 §EN-6 与契约门禁，
// 那是另一个提交。这里先不做，而不是写一条 entity_type 拼错的审计。
const (
	maxAnnouncementTitleLen = 120
	maxAnnouncementBodyLen  = 5000
)

func announcementOf(row struct {
	ID          int64
	Title       string
	Body        string
	Status      string
	PublishedAt pgtype.Timestamptz
	CreatedAt   pgtype.Timestamptz
	UpdatedAt   pgtype.Timestamptz
}) api.Announcement {
	item := api.Announcement{
		Id:        row.ID,
		Title:     row.Title,
		Body:      row.Body,
		Status:    row.Status,
		CreatedAt: row.CreatedAt.Time,
		UpdatedAt: row.UpdatedAt.Time,
	}
	if row.PublishedAt.Valid {
		publishedAt := row.PublishedAt.Time
		item.PublishedAt = &publishedAt
	}
	return item
}

func (h *Handler) ListAnnouncements(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	rows, err := h.queries.ListPublishedAnnouncements(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	items := make([]api.Announcement, 0, len(rows))
	for _, row := range rows {
		items = append(items, announcementOf(row))
	}
	writeJSON(w, http.StatusOK, api.AnnouncementList{Items: items})
}

func (h *Handler) ListAdminAnnouncements(w http.ResponseWriter, r *http.Request, params api.ListAdminAnnouncementsParams) {
	if h.identity == nil || h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	if _, ok := h.requireSettingWrite(ctx, w, r); !ok {
		return
	}
	status := ""
	if params.Status != nil {
		status = strings.TrimSpace(*params.Status)
		switch status {
		case "", "draft", "published", "archived":
		default:
			writeError(w, http.StatusBadRequest, api.InvalidParam, "状态只有 draft / published / archived")
			return
		}
	}
	page, pageSize, ok := paginate(w, params.Page, params.PageSize)
	if !ok {
		return
	}
	total, err := h.queries.CountAdminAnnouncements(ctx, status)
	if err != nil {
		unavailable(w, err)
		return
	}
	rows, err := h.queries.ListAdminAnnouncements(ctx, store.ListAdminAnnouncementsParams{
		Status:    status,
		RowLimit:  int32(pageSize),
		RowOffset: int32((page - 1) * pageSize),
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	items := make([]api.Announcement, 0, len(rows))
	for _, row := range rows {
		items = append(items, announcementOf(row))
	}
	writeJSON(w, http.StatusOK, api.AdminAnnouncementList{Items: items, Page: page, PageSize: pageSize, Total: int(total)})
}

func (h *Handler) CreateAnnouncement(w http.ResponseWriter, r *http.Request) {
	if h.identity == nil || h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	actor, ok := h.requireSettingWrite(ctx, w, r)
	if !ok {
		return
	}
	var body api.AnnouncementDraftRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	title := strings.TrimSpace(body.Title)
	if title == "" || len([]rune(title)) > maxAnnouncementTitleLen {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "标题要有内容且不超过 120 个字")
		return
	}
	announcementBody := ""
	if body.Body != nil {
		announcementBody = strings.TrimSpace(*body.Body)
		if len([]rune(announcementBody)) > maxAnnouncementBodyLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "正文最多 5000 个字")
			return
		}
	}
	created, err := h.queries.CreateAnnouncement(ctx, store.CreateAnnouncementParams{
		Title:     title,
		Body:      announcementBody,
		CreatedBy: pgtype.Int8{Int64: actor.AccountID, Valid: true},
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	row, err := h.queries.GetAnnouncement(ctx, created)
	if err != nil {
		unavailable(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, announcementOf(row))
}

func (h *Handler) UpdateAnnouncement(w http.ResponseWriter, r *http.Request, id int64) {
	if h.identity == nil || h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	if _, ok := h.requireSettingWrite(ctx, w, r); !ok {
		return
	}
	var body api.AnnouncementUpdateRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	if body.Title == nil && body.Body == nil && body.Status == nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "至少要改一项")
		return
	}

	current, err := h.queries.GetAnnouncement(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这条公告")
			return
		}
		unavailable(w, err)
		return
	}

	title := current.Title
	if body.Title != nil {
		title = strings.TrimSpace(*body.Title)
		if title == "" || len([]rune(title)) > maxAnnouncementTitleLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "标题要有内容且不超过 120 个字")
			return
		}
	}
	announcementBody := current.Body
	if body.Body != nil {
		announcementBody = strings.TrimSpace(*body.Body)
		if len([]rune(announcementBody)) > maxAnnouncementBodyLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "正文最多 5000 个字")
			return
		}
	}

	status := current.Status
	publishedAt := current.PublishedAt
	if body.Status != nil {
		status = strings.TrimSpace(*body.Status)
		if status == current.Status {
			// 同状态：不跃迁、不动发布时间。
			status = current.Status
		} else {
			allowed := (current.Status == "draft" && status == "published") ||
				(current.Status == "published" && status == "archived") ||
				(current.Status == "archived" && status == "published")
			if !allowed {
				writeError(w, http.StatusBadRequest, api.InvalidParam, "状态只能 draft → published → archived、archived → published")
				return
			}
			if status == "published" && !publishedAt.Valid {
				publishedAt = pgtype.Timestamptz{Time: time.Now().UTC(), Valid: true}
			}
		}
	}

	if err := h.queries.UpdateAnnouncement(ctx, store.UpdateAnnouncementParams{
		ID:          id,
		Title:       title,
		Body:        announcementBody,
		Status:      status,
		PublishedAt: publishedAt,
	}); err != nil {
		unavailable(w, err)
		return
	}
	row, err := h.queries.GetAnnouncement(ctx, id)
	if err != nil {
		unavailable(w, err)
		return
	}
	writeJSON(w, http.StatusOK, announcementOf(row))
}

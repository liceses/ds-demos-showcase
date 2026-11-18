package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// GetUserProfile 对应 GET /api/v1/u/{username}。
//
// # 为什么只给公开字段
//
// 资料页是「这个人还在」的声明：展示名、简介、头像、加入时间。邮箱、角色、状态、
// 等级属于本人（`/me`）或治理端，不在这里出现——同一个 schema 想同时服务两类读者，
// 最后就会靠前端裁剪字段，而裁剪忘掉一处就是一次泄露。
//
// # 为什么注销之后是 404
//
// `status = 'deleted'` 的账号没有可声明的东西；查询里就把它挡掉，
// 不让「资料页还在、作品却没了」这种半截状态出现。
func (h *Handler) GetUserProfile(w http.ResponseWriter, r *http.Request, username string) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}

	name := strings.TrimSpace(username)
	// 空名字与超长名字都不可能是库里的一行：直接 404，不必去数据库跑一趟。
	// （路由保证 username 段非空，但长度是用户能改的。）
	if name == "" || len([]rune(name)) > maxUsernameLen {
		writeError(w, http.StatusNotFound, api.NotFound, "没有这位作者")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	row, err := h.queries.GetPublicProfile(ctx, name)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这位作者")
			return
		}
		unavailable(w, err)
		return
	}

	writeJSON(w, http.StatusOK, publicProfileOf(row.Username, row.DisplayName, row.Bio, row.AvatarUrl, row.CreatedAt.Time))
}

// GetMyProfile 对应 GET /api/v1/me/profile。
//
// 与公开资料页共用同一个响应模型：本人看自己不额外给邮箱——邮箱在 `GET /me` 里。
// 同一个值有两条读法时，其中一条迟早会忘了脱敏。
func (h *Handler) GetMyProfile(w http.ResponseWriter, r *http.Request) {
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

	row, err := h.queries.GetMyProfile(ctx, account.Sub)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// 账号在但资料行缺：数据不一致，不是「没这个人」。
			writeError(w, http.StatusNotFound, api.NotFound, "资料不存在")
			return
		}
		unavailable(w, err)
		return
	}

	writeJSON(w, http.StatusOK, publicProfileOf(row.Username, row.DisplayName, row.Bio, row.AvatarUrl, row.CreatedAt.Time))
}

// UpdateMyProfile 对应 PATCH /api/v1/me/profile。
//
// # PATCH 语义：省略即不变
//
// 只改传了的字段；传空串才是清空（昵称清空后展示时回退到 username）。
// 先读后写而不是「用 SQL 的 COALESCE 猜」：读出来的值就是「没传字段应该保留成什么」，
// 这件事在 Go 里写清楚，比在 SQL 里塞三个 CASE 更好读。
//
// # 为什么不接受 username
//
// 它是作者页地址的一部分（/u/:username）。改名等于让所有已发出的链接同时失效，
// 那要一条带重定向历史的路径，不是这个端点顺手能做的事。
func (h *Handler) UpdateMyProfile(w http.ResponseWriter, r *http.Request) {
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

	var body api.UpdateProfileRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}

	row, err := h.queries.GetMyProfile(ctx, account.Sub)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "资料不存在")
			return
		}
		unavailable(w, err)
		return
	}

	displayName := row.DisplayName
	if body.DisplayName != nil {
		displayName = strings.TrimSpace(*body.DisplayName)
		if len([]rune(displayName)) > maxDisplayNameLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "昵称最多 50 个字")
			return
		}
	}
	bio := row.Bio
	if body.Bio != nil {
		bio = strings.TrimSpace(*body.Bio)
		if len([]rune(bio)) > maxBioLen {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "简介最多 500 个字")
			return
		}
	}

	if err := h.queries.UpdateMyProfile(ctx, store.UpdateMyProfileParams{
		DisplayName: displayName,
		Bio:         bio,
		Sub:         account.Sub,
	}); err != nil {
		unavailable(w, err)
		return
	}

	// 重新读一次：头像与加入时间不在 profiles 表里，改完必须回到同一个形状。
	updated, err := h.queries.GetMyProfile(ctx, account.Sub)
	if err != nil {
		unavailable(w, err)
		return
	}
	writeJSON(w, http.StatusOK, publicProfileOf(updated.Username, updated.DisplayName, updated.Bio, updated.AvatarUrl, updated.CreatedAt.Time))
}

// publicProfileOf 把一条资料行折成响应体。
//
// avatarUrl 没值给 null 而不是空串：空串会把「有没有头像」变成「字符串是不是空」，
// 前端每处用到它都要多推断一次。
func publicProfileOf(username, displayName, bio, avatarURL string, joinedAt time.Time) api.PublicProfile {
	profile := api.PublicProfile{
		Username:    username,
		DisplayName: displayName,
		Bio:         bio,
		JoinedAt:    joinedAt,
	}
	if avatarURL != "" {
		url := avatarURL
		profile.AvatarUrl = &url
	}
	return profile
}

package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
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

	profile := api.PublicProfile{
		Username:    row.Username,
		DisplayName: row.DisplayName,
		Bio:         row.Bio,
		JoinedAt:    row.CreatedAt.Time,
	}
	// 契约里 avatarUrl 可空：没上传过头像时给 null，让前端画占位。
	// 给空串就把「有没有头像」变成「字符串是不是空」这一层额外推断。
	if row.AvatarUrl != "" {
		url := row.AvatarUrl
		profile.AvatarUrl = &url
	}
	writeJSON(w, http.StatusOK, profile)
}

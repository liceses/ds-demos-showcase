package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// forbiddenSettingWrite 是 setting.write 那道门在无权限时的中文。
//
// 站点参数与站点公告共用同一个权限键，也就共用同一句话。它对公告读起来别扭
// （「没有改站点参数的权限」），但两者是同一个运营动作；五个调用点各写一遍，
// 改一处漏一处只会是时间问题。所以只留这一个常量。
const forbiddenSettingWrite = "没有改站点参数的权限"

// 站点参数（setting.write）。
//
// # 为什么改一项要写审计
//
// 分页上限、保留天数这类值是**全站生效**的：改错一次，所有列表变慢或所有记录提前消失。
// 审计里留下的 before/after 是唯一能回答「什么时候谁把它改成 15 的」的东西。
//
// # 为什么默认值不在接口里
//
// 注册表（setting_keys）是默认值的唯一出处；没有值行时返回它。代码里再写一份默认值，
// 改注册表时就会有一半读法停在旧默认上。
func (h *Handler) ListSiteSettings(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	if _, ok := h.requireActorPermission(ctx, w, r, identity.PermSettingWrite, forbiddenSettingWrite); !ok {
		return
	}

	rows, err := h.queries.ListSiteSettings(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.Setting, 0, len(rows))
	for _, row := range rows {
		value := decodeSnapshot(row.Value)
		items = append(items, api.Setting{
			Key:         row.Key,
			ValueType:   row.ValueType,
			Description: row.Description,
			Value:       value,
		})
	}
	writeJSON(w, http.StatusOK, api.SettingList{Items: items})
}

func (h *Handler) UpdateSiteSetting(w http.ResponseWriter, r *http.Request, key string) {
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	actor, ok := h.requireActorPermission(ctx, w, r, identity.PermSettingWrite, forbiddenSettingWrite)
	if !ok {
		return
	}

	var body api.UpdateSettingRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}

	setting, err := h.queries.GetSiteSettingKeyByKey(ctx, key)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "没有这个设置项")
			return
		}
		unavailable(w, err)
		return
	}

	value, problem := validateSettingValue(setting.ValueType, body.Value)
	if problem != "" {
		writeError(w, http.StatusBadRequest, api.InvalidParam, problem)
		return
	}
	payload, err := json.Marshal(value)
	if err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "这个取值无法保存")
		return
	}

	// 改前快照：只读已存的值行；没有就是「还在用默认值」，审计里记 null。
	var before any
	if existing, err := h.queries.GetSiteSettingByKey(ctx, key); err == nil {
		before = map[string]any{"value": decodeSnapshot(existing.Value)}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		unavailable(w, err)
		return
	}

	saved, err := h.queries.UpsertSiteSetting(ctx, store.UpsertSiteSettingParams{
		Key:       setting.Key,
		ValueType: setting.ValueType,
		Value:     payload,
		UpdatedBy: pgtype.Int8{Int64: actor.AccountID, Valid: true},
	})
	if err != nil {
		unavailable(w, err)
		return
	}

	afterJSON, _ := json.Marshal(map[string]any{"value": value})
	beforeJSON := []byte("null")
	if before != nil {
		beforeJSON, _ = json.Marshal(before)
	}
	if err := h.queries.InsertAuditLog(ctx, store.InsertAuditLogParams{
		ActorID:    pgtype.Int8{Int64: actor.AccountID, Valid: true},
		ActorRole:  actor.Role,
		Action:     "update",
		EntityType: "setting",
		EntityID:   saved.ID,
		Before:     beforeJSON,
		After:      afterJSON,
		Reason:     "",
	}); err != nil {
		// 审计失败不回滚：值已经改了，把已生效的动作报成失败会让操作员重做一次。
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	// 回包用解码后的值，保证与 GET 同一种形状（jsonb 原样字节会让 number 变成 90 而不是 90.0 之类）。
	writeJSON(w, http.StatusOK, api.Setting{
		Key:         setting.Key,
		ValueType:   setting.ValueType,
		Description: setting.Description,
		Value:       decodeSnapshot(saved.Value),
	})
}

// validateSettingValue 把请求里的 JSON 值收窄到注册表声明的类型。
//
// number 只收整数：这些数最终是分页大小、保留天数、字节数，小数在语义上不成立。
func validateSettingValue(valueType string, raw any) (any, string) {
	switch valueType {
	case "boolean":
		value, ok := raw.(bool)
		if !ok {
			return nil, "这一项只收 true / false"
		}
		return value, ""
	case "number":
		number, ok := raw.(float64)
		if !ok || math.Trunc(number) != number {
			return nil, "这一项是整数"
		}
		return int64(number), ""
	case "string":
		value, ok := raw.(string)
		if !ok {
			return nil, "这一项是字符串"
		}
		return value, ""
	default:
		switch raw.(type) {
		case map[string]any, []any:
			return raw, ""
		default:
			return nil, fmt.Sprintf("这一项要 JSON 对象或数组（当前是 %s）", valueType)
		}
	}
}

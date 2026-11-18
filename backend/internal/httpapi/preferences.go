package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 偏好设置（设置域的首批用户级键）。
//
// # 为什么默认值不在代码里
//
// 注册表（`setting_keys`）是默认值的唯一出处：没存过值行的用户读到的是那一行。
// 代码里再写一遍默认值，改注册表时就会有一半用户停在旧默认上，而没有人看得出来。
//
// # 为什么这个端点按「一次一项」写
//
// 值的类型由注册表决定。批量写会把「哪一项不合法」压成一句含糊的报错，
// 而设置页恰恰要能把错误指到具体那一行。

// prefMaxFallback 是「同键没有站点值时」的兜底上限。
//
// 只在注册表缺站点行时用到；正常情况（notify.retention_days 有站点值）走站点值，
// 因为「用户只能配得比站点更短」这条规则的上限属于站点，不属于代码。
const prefMaxFallback = 3650

func (h *Handler) ListMyPreferences(w http.ResponseWriter, r *http.Request) {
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

	rows, err := h.queries.ListUserPreferences(ctx, account.ID)
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.Preference, 0, len(rows))
	for _, row := range rows {
		var value any
		if err := json.Unmarshal(row.Value, &value); err != nil {
			// 库里的 JSON 坏了是数据问题，不是用户输入问题：按依赖不可用处理。
			unavailable(w, fmt.Errorf("preference %s: %w", row.Key, err))
			return
		}
		items = append(items, api.Preference{
			Key:         row.Key,
			ValueType:   api.PreferenceValueType(row.ValueType),
			Description: row.Description,
			Value:       value,
		})
	}

	writeJSON(w, http.StatusOK, api.PreferenceList{Items: items})
}

func (h *Handler) UpdateMyPreference(w http.ResponseWriter, r *http.Request) {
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

	var body api.UpdatePreferenceRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}

	key, err := h.queries.GetUserSettingKey(ctx, body.Key)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "没有这个设置项")
			return
		}
		unavailable(w, err)
		return
	}

	value, problem := h.validatePreference(ctx, key.Key, key.ValueType, body.Value)
	if problem != "" {
		writeError(w, http.StatusBadRequest, api.InvalidParam, problem)
		return
	}

	payload, err := json.Marshal(value)
	if err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "这个取值无法保存")
		return
	}
	if err := h.queries.UpsertUserPreference(ctx, store.UpsertUserPreferenceParams{
		AccountID: account.ID,
		Key:       key.Key,
		ValueType: key.ValueType,
		Value:     payload,
	}); err != nil {
		unavailable(w, err)
		return
	}

	writeJSON(w, http.StatusOK, api.Preference{
		Key:       key.Key,
		ValueType: api.PreferenceValueType(key.ValueType),
		// 说明取自注册表是查询时带的；这里改完只回这一项，说明由前端沿用列表里的那份。
		Description: "",
		Value:       value,
	})
}

// validatePreference 把请求里的 JSON 值收窄到注册表声明的类型。
//
// 返回归一化之后的值（number 转成 int64，避免 90.0 这种形状进库）与一句中文问题说明；
// 没问题时说明为空串。
func (h *Handler) validatePreference(ctx context.Context, key, valueType string, raw any) (any, string) {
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
		if number < 1 {
			return nil, "这一项至少是 1"
		}
		// 上限读站点值：notify.retention_days 的规则是「用户只能配得比站点更短」。
		limit := int64(prefMaxFallback)
		if rawLimit, err := h.queries.GetSiteSettingNumber(ctx, key); err == nil {
			if parsed, err := strconv.ParseInt(rawLimit, 10, 64); err == nil {
				limit = parsed
			}
		}
		if int64(number) > limit {
			return nil, fmt.Sprintf("这一项不能超过站点值 %d", limit)
		}
		return int64(number), ""
	case "string":
		value, ok := raw.(string)
		if !ok {
			return nil, "这一项是字符串"
		}
		return value, ""
	default:
		// json：对象或数组。标量走到这里说明注册表与客户端理解不一致。
		switch raw.(type) {
		case map[string]any, []any:
			return raw, ""
		default:
			return nil, "这一项要 JSON 对象或数组"
		}
	}
}

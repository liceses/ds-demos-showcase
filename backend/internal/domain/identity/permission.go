package identity

import (
	"context"
	"fmt"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// StorePermissionChecker 是 PermissionChecker 的生产实现：把 store 的权限查询
// （accounts.role → role_permissions 展开）接成 Authorizer 的那半边 seam。
//
// 它留在身份域而不是 httpapi：权限是身份域的事实，传输层只该拿到「能不能」。
// 迁移收口之后，全仓对 role_permissions 的查询只剩这一处（生成物除外）。
type StorePermissionChecker struct{ q *store.Queries }

// NewStorePermissionChecker 组装。q 必须非 nil：接线与否由传输层在装配时判定，
// 它不该在这里再判一次「没接线」——那是响应长什么样的问题，领域不认识。
func NewStorePermissionChecker(q *store.Queries) StorePermissionChecker {
	return StorePermissionChecker{q: q}
}

// HasPermission 查一个权限键。账号不存在、角色没绑这个键、键拼错，一律 (false, nil)：
// 三种情况不区分，区分了就是把「这个权限键存不存在」暴露给调用方。
//
// 查询失败则原样包回去：折成 false 就是静默降权，而「静默放行」与「静默拒绝」
// 在这里是两个方向的事故。
func (c StorePermissionChecker) HasPermission(ctx context.Context, sub, permissionKey string) (bool, error) {
	ok, err := c.q.HasPermission(ctx, store.HasPermissionParams{Sub: sub, PermissionKey: permissionKey})
	if err != nil {
		return false, fmt.Errorf("identity: 查权限失败: %w", err)
	}
	return ok, nil
}

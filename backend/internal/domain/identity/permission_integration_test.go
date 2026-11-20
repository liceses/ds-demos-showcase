package identity

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 权限适配器的集成测试：真正走 SQL 的「accounts.role → role_permissions」展开。
// Authorizer 的单测证明判定是对的；这一条证明生产端的两半接得上——同一个 sub，
// 绑了的权限键回 true，没绑的回 false，账号不存在也是 false（不区分原因）。
func TestIntegrationStorePermissionChecker(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	const (
		sub  = "it-permission-adapter"
		role = "it-adapter-role"
		key  = "it.permission.adapter"
	)
	// 先清一遍：上一轮被中断时残留的行会让插入撞主键，看起来像业务 bug。
	// 顺序与外键相反：先账号与投影行，再授权行，最后角色与权限键。
	cleanup := func() {
		_, _ = pool.Exec(ctx, "DELETE FROM accounts WHERE sub = $1", sub)
		_, _ = pool.Exec(ctx, "DELETE FROM users WHERE sub = $1", sub)
		_, _ = pool.Exec(ctx, "DELETE FROM role_permissions WHERE role_key = $1", role)
		_, _ = pool.Exec(ctx, "DELETE FROM permissions WHERE key = $1", key)
		_, _ = pool.Exec(ctx, "DELETE FROM roles WHERE key = $1", role)
	}
	cleanup()
	t.Cleanup(cleanup)

	// 自建角色与权限键，不去借内置角色：借了就意味着「admin 恰好绑了哪个键」
	// 会成为这条用例的隐含前提，而权限矩阵是会变的。
	if _, err := pool.Exec(ctx,
		"INSERT INTO roles (key, name) VALUES ($1, '适配器测试角色')", role); err != nil {
		t.Fatalf("建角色失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO permissions (key, description) VALUES ($1, '适配器测试用')", key); err != nil {
		t.Fatalf("建权限键失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO role_permissions (role_key, permission_key) VALUES ($1, $2)", role, key); err != nil {
		t.Fatalf("绑权限失败: %v", err)
	}
	// accounts 与 users 成对建：两条 id 序列必须一起走。只建一半会让后面别的用例里
	// 「账号 id 与用户 id 恰好相同」这条既有夹具假设失效——那看起来像业务 bug，
	// 实际是测试自己把共享库弄歪了。
	if _, err := pool.Exec(ctx,
		"INSERT INTO accounts (sub, status, role) VALUES ($1, 'active', $2)", sub, role); err != nil {
		t.Fatalf("建账号失败: %v", err)
	}
	if _, err := pool.Exec(ctx, "INSERT INTO users (sub) VALUES ($1)", sub); err != nil {
		t.Fatalf("建用户投影失败: %v", err)
	}

	checker := NewStorePermissionChecker(store.New(pool))
	ok, err := checker.HasPermission(ctx, sub, key)
	if err != nil {
		t.Fatalf("查权限不该报错: %v", err)
	}
	if !ok {
		t.Fatal("角色绑了这个键，应当回 true")
	}

	// 没绑的键与不存在的账号都是 (false, nil)：调用方看不出「这个键存不存在」。
	for _, tc := range []struct{ name, sub, key string }{
		{"角色没绑这个键", sub, "it.permission.absent"},
		{"账号不存在", "it-permission-nobody", key},
	} {
		ok, err := checker.HasPermission(ctx, tc.sub, tc.key)
		if err != nil {
			t.Fatalf("%s：查权限不该报错: %v", tc.name, err)
		}
		if ok {
			t.Fatalf("%s：不该放行", tc.name)
		}
	}
}

// 查询本身失败必须上抛，不能折成 false：折成 false 就是静默降权，
// 一次数据库抖动会变成「所有人突然没权限」，日志里还什么都没有。
func TestIntegrationStorePermissionCheckerFailure(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL 未设置，跳过集成测试（CI 里会设）")
	}
	// 关掉一个刚开的池来制造确定性故障：比「造一条坏 SQL」更接近真实事故形态。
	dead, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("连接测试库失败: %v", err)
	}
	dead.Close()

	checker := NewStorePermissionChecker(store.New(dead))
	ok, err := checker.HasPermission(context.Background(), "it-permission-adapter", "it.permission.adapter")
	if err == nil {
		t.Fatal("池已关闭时查权限必须报错，不能静默折成 false")
	}
	if ok {
		t.Fatal("故障不能被当成放行")
	}
}

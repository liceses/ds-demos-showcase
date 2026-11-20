package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/model"
)

// 「暂停放行、封禁拒绝」在 HTTP 层的第一次落地：同一份会话 cookie，账号被暂停时
// 读本人资料仍然 200，被封禁时立刻 403。
//
// 这条口径以前只活在身份域的一行注释里（「暂停是内容层面的处置，不是身份问题」）。
// 现在它是 Authorizer 的接口保证，由这条用例按住：谁把 suspended 改成拒绝，这里会红。
//
// 用真库而不是 fake：要证明的是「会话查询读到的是 accounts 的当前状态，不是签发时的
// 快照」——封禁之后旧 cookie 必须立刻失效，这一条只有穿过 SQL 才成立。
func TestIntegrationSuspendedAndBannedSession(t *testing.T) {
	h, _, pool := newSortHandler(t)
	const sid = "it-session-actor-aaaaaaaaaaaaaaa"
	seedMe(t, pool, sid)
	ctx := context.Background()

	// 暂停：内容层面的处置。会话照常解析出这个人，读本人资料 200。
	// ck_accounts_previous_status 要求 suspended 的 previous_status 恰好是 active，
	// 所以这里把当前状态（active）写进去，不硬编码。
	if _, err := pool.Exec(ctx,
		"UPDATE accounts SET previous_status = status, status = 'suspended' WHERE sub = 'ITSESSION0000000000000000AA'"); err != nil {
		t.Fatalf("设置暂停失败: %v", err)
	}
	rec := myProfileCall(t, h, http.MethodGet, "", sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("暂停账号读本人资料应 200，实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	var profile api.PublicProfile
	if err := json.Unmarshal(rec.Body.Bytes(), &profile); err != nil {
		t.Fatalf("暂停账号的资料不是合法 JSON: %v", err)
	}
	if profile.Username != "it-me" {
		t.Fatalf("暂停账号读到的不是本人资料: %+v", profile)
	}

	// 封禁：同一份 cookie 立刻失效。403 而不是 401——401 会让人以为该重新登录，
	// 而重新登录只会再吃一次 403。文案与改造前逐字一致。
	if _, err := pool.Exec(ctx,
		"UPDATE accounts SET previous_status = 'suspended', status = 'banned' WHERE sub = 'ITSESSION0000000000000000AA'"); err != nil {
		t.Fatalf("设置封禁失败: %v", err)
	}
	rec = myProfileCall(t, h, http.MethodGet, "", sid)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("封禁账号读本人资料应 403，实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	var body api.Error
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("封禁响应不是合法错误体: %v", err)
	}
	if body.Code != api.Forbidden || body.Message != "账号已被封禁" {
		t.Fatalf("封禁的响应体变了: %+v", body)
	}
}

// 权限键常量必须与库里的种子逐字一致。
//
// 键的取值是**数据**（permissions 表，标准对象 §EN-4），常量只是给它起了个编译期的
// 名字。改一个没有配套迁移的值，端点会去查一个永远为空的键，把「有权限」判成
// 「没权限」——那种改动在任何编译期检查里都合法，只有这条用例会红。
//
// 种子分别在 db/schema/20-governance.sql、db/migrations/0011 与 db/migrations/0020。
// 这里不复制种子，直接问库。
func TestIntegrationPermissionKeysMatchSeed(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()

	for _, key := range []struct{ name, value string }{
		{"demo.PermReview", demo.PermReview},
		{"demo.PermPublish", demo.PermPublish},
		{"demo.PermFeatured", demo.PermFeatured},
		{"model.PermImport", model.PermImport},
		// 治理端六个键：账号读 / 改角色 / 改状态 / 审计读 / 站点参数写 / 分类词表改。
		{"identity.PermUserRead", identity.PermUserRead},
		{"identity.PermUserRole", identity.PermUserRole},
		{"identity.PermUserStatus", identity.PermUserStatus},
		{"identity.PermAuditRead", identity.PermAuditRead},
		{"identity.PermSettingWrite", identity.PermSettingWrite},
		{"identity.PermClassificationEdit", identity.PermClassificationEdit},
	} {
		var exists bool
		if err := pool.QueryRow(ctx,
			"SELECT EXISTS (SELECT 1 FROM permissions WHERE key = $1)", key.value).Scan(&exists); err != nil {
			t.Fatalf("查权限键 %s 失败: %v", key.name, err)
		}
		if !exists {
			t.Fatalf("%s = %q 不在 permissions 表里（常量与迁移种子走样）", key.name, key.value)
		}
	}
}

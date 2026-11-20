package identity

import (
	"context"
	"errors"
	"testing"
)

// 身份域 Authorizer 的单测：不连库、不起 HTTP，两个依赖都是 fake。
// 判定口径（未登录 / 封禁 / 暂停 / 有权限 / 无权限）在这里一次钉死，
// 传输层只负责把错误翻成状态码。

// fakeSessions 是 SessionReader 的替身：把「会话 ID → 账号」写成一张表。
// 表里没有的会话按生产端的口径回 ErrUnauthorized——不存在、过期、已吊销
// 三种原因故意不区分。
type fakeSessions struct {
	accounts map[string]Account
	err      error
}

func (f fakeSessions) Me(_ context.Context, sessionID string) (Account, error) {
	if f.err != nil {
		return Account{}, f.err
	}
	account, ok := f.accounts[sessionID]
	if !ok {
		return Account{}, ErrUnauthorized
	}
	return account, nil
}

// fakePermissions 是 PermissionChecker 的替身。allowed 决定答案，
// err 模拟「查询本身坏了」——那是故障，不是「没权限」。
type fakePermissions struct {
	allowed bool
	err     error
}

func (f fakePermissions) HasPermission(_ context.Context, _, _ string) (bool, error) {
	return f.allowed, f.err
}

// 没带会话就是没登录。这里把 SessionReader 设成「一调就报错」：
// 空会话必须不碰它——先短路再查库，少一次没必要的查询，
// 也少一个把数据库故障误报成 401 的机会。
func TestAuthorizerRequireWithoutSession(t *testing.T) {
	boom := errors.New("fake: 不该被调用")
	authz := NewAuthorizer(fakeSessions{err: boom}, fakePermissions{})

	actor, err := authz.Require(context.Background(), "")
	if !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("没有会话应当是 ErrUnauthorized，实际 %v", err)
	}
	if actor != (Actor{}) {
		t.Fatalf("未登录不该返回调用者，实际 %+v", actor)
	}
}

// 会话有效时，Actor 逐字段对齐来源账号。少一个字段（比如 UserID）不会在这里炸，
// 要等到写审计时才发现 actor_id 全是 0——所以这条用例按字段比，不按「不为零」比。
func TestAuthorizerRequireReturnsActor(t *testing.T) {
	account := Account{
		ID:          7,
		UserID:      11,
		Sub:         "sub-7",
		Username:    "seven",
		DisplayName: "七",
		Email:       "seven@example.com",
		Role:        "moderator",
		Status:      "active",
		Level:       3,
	}
	authz := NewAuthorizer(fakeSessions{accounts: map[string]Account{"sid": account}}, fakePermissions{})

	actor, err := authz.Require(context.Background(), "sid")
	if err != nil {
		t.Fatalf("有效会话不该报错: %v", err)
	}
	want := Actor{AccountID: 7, UserID: 11, Sub: "sub-7", Role: "moderator", Status: "active"}
	if actor != want {
		t.Fatalf("Actor 与来源账号不一致:\n got %+v\nwant %+v", actor, want)
	}
}

// 会话不存在 / 已过期 / 已吊销：与「没带会话」同一个错误，不区分原因。
func TestAuthorizerRequireUnknownSession(t *testing.T) {
	authz := NewAuthorizer(fakeSessions{accounts: map[string]Account{}}, fakePermissions{})

	actor, err := authz.Require(context.Background(), "gone")
	if !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("不存在的会话应当是 ErrUnauthorized，实际 %v", err)
	}
	if actor != (Actor{}) {
		t.Fatalf("未登录不该返回调用者，实际 %+v", actor)
	}
}

// 读会话本身失败（连接断了之类）要原样往上抛，不能折成「未登录」：
// 折了之后，数据库抖一下用户就被踢到登录页，而他重新登录也还是不通。
func TestAuthorizerRequireSessionReadFailure(t *testing.T) {
	boom := errors.New("fake: 查会话失败")
	authz := NewAuthorizer(fakeSessions{err: boom}, fakePermissions{})

	actor, err := authz.Require(context.Background(), "sid")
	if !errors.Is(err, boom) {
		t.Fatalf("读会话的故障应当原样上抛，实际 %v", err)
	}
	if errors.Is(err, ErrUnauthorized) || errors.Is(err, ErrAccountBanned) {
		t.Fatalf("故障不该被折成身份判定错误，实际 %v", err)
	}
	if actor != (Actor{}) {
		t.Fatalf("读会话失败不该返回调用者，实际 %+v", actor)
	}
}

// 封禁账号不能以已授权身份进站：与登录同一口径（ErrAccountBanned）。
// 权限那边一律放行，返回的仍必须是封禁错误——状态判定压过权限判定。
func TestAuthorizerRequireBannedAccount(t *testing.T) {
	account := Account{ID: 3, UserID: 4, Sub: "sub-3", Role: "admin", Status: "banned"}
	authz := NewAuthorizer(fakeSessions{accounts: map[string]Account{"sid": account}}, fakePermissions{allowed: true})

	actor, err := authz.Require(context.Background(), "sid")
	if !errors.Is(err, ErrAccountBanned) {
		t.Fatalf("封禁账号应当是 ErrAccountBanned，实际 %v", err)
	}
	if actor != (Actor{}) {
		t.Fatalf("封禁账号不该返回调用者，实际 %+v", actor)
	}
}

// 暂停放行：暂停是对内容的处置，不是身份问题（身份域既有口径）。
// 这条以前只活在注释里，现在由用例钉住——将来把 suspended 改成拒绝，这条会红。
func TestAuthorizerRequireSuspendedAccount(t *testing.T) {
	account := Account{ID: 5, UserID: 6, Sub: "sub-5", Role: "user", Status: "suspended"}
	authz := NewAuthorizer(fakeSessions{accounts: map[string]Account{"sid": account}}, fakePermissions{})

	actor, err := authz.Require(context.Background(), "sid")
	if err != nil {
		t.Fatalf("暂停的账号应当放行: %v", err)
	}
	want := Actor{AccountID: 5, UserID: 6, Sub: "sub-5", Role: "user", Status: "suspended"}
	if actor != want {
		t.Fatalf("暂停账号的 Actor 不对:\n got %+v\nwant %+v", actor, want)
	}
}

// 已注销的账号不再解析出一个人：按未登录处理。会话查询本身会过滤 deleted，
// 这里是第二道——换一个 SessionReader 实现不该把注销账号放回来。
func TestAuthorizerRequireDeletedAccount(t *testing.T) {
	account := Account{ID: 8, UserID: 9, Sub: "sub-8", Role: "user", Status: "deleted"}
	authz := NewAuthorizer(fakeSessions{accounts: map[string]Account{"sid": account}}, fakePermissions{})

	actor, err := authz.Require(context.Background(), "sid")
	if !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("已注销账号应当是 ErrUnauthorized，实际 %v", err)
	}
	if actor != (Actor{}) {
		t.Fatalf("已注销账号不该返回调用者，实际 %+v", actor)
	}
}

// 有权限：返回的就是会话解析出的那个人，不需要再查一次会话。
func TestAuthorizerRequirePermission(t *testing.T) {
	account := Account{ID: 7, UserID: 11, Sub: "sub-7", Role: "moderator", Status: "active"}
	authz := NewAuthorizer(fakeSessions{accounts: map[string]Account{"sid": account}}, fakePermissions{allowed: true})

	actor, err := authz.RequirePermission(context.Background(), "sid", "demo.review")
	if err != nil {
		t.Fatalf("有权限不该报错: %v", err)
	}
	want := Actor{AccountID: 7, UserID: 11, Sub: "sub-7", Role: "moderator", Status: "active"}
	if actor != want {
		t.Fatalf("持权限的 Actor 不对:\n got %+v\nwant %+v", actor, want)
	}
}

// 没有这个权限：ErrForbidden。它必须与「未登录」分开——401 该去登录页，
// 403 该提示无权；混成一个值，用户会在两个页面之间来回弹。
func TestAuthorizerRequirePermissionDenied(t *testing.T) {
	account := Account{ID: 7, UserID: 11, Sub: "sub-7", Role: "user", Status: "active"}
	authz := NewAuthorizer(fakeSessions{accounts: map[string]Account{"sid": account}}, fakePermissions{allowed: false})

	actor, err := authz.RequirePermission(context.Background(), "sid", "demo.review")
	if !errors.Is(err, ErrForbidden) {
		t.Fatalf("无权限应当是 ErrForbidden，实际 %v", err)
	}
	if errors.Is(err, ErrUnauthorized) {
		t.Fatalf("无权限不该被折成未登录")
	}
	if actor != (Actor{}) {
		t.Fatalf("无权限不该返回调用者，实际 %+v", actor)
	}
}

// 权限查询本身坏了：错误上抛，既不折成「没权限」，更不放行。
// 折成 false，一次数据库故障就变成「所有人突然没权限」；折成 true 更糟。
func TestAuthorizerRequirePermissionCheckerFailure(t *testing.T) {
	boom := errors.New("fake: 查权限失败")
	account := Account{ID: 7, UserID: 11, Sub: "sub-7", Role: "admin", Status: "active"}
	authz := NewAuthorizer(fakeSessions{accounts: map[string]Account{"sid": account}}, fakePermissions{err: boom})

	actor, err := authz.RequirePermission(context.Background(), "sid", "demo.review")
	if !errors.Is(err, boom) {
		t.Fatalf("查权限的故障应当原样上抛，实际 %v", err)
	}
	if errors.Is(err, ErrForbidden) || errors.Is(err, ErrUnauthorized) {
		t.Fatalf("故障不该被折成权限判定错误，实际 %v", err)
	}
	if actor != (Actor{}) {
		t.Fatalf("查权限失败不该返回调用者，实际 %+v", actor)
	}
}

// 会话本身有问题时轮不到权限：没会话就没有 sub 可查，回未登录而不是无权限。
func TestAuthorizerRequirePermissionNeedsSession(t *testing.T) {
	authz := NewAuthorizer(fakeSessions{accounts: map[string]Account{}}, fakePermissions{allowed: true})

	actor, err := authz.RequirePermission(context.Background(), "gone", "demo.review")
	if !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("无效会话应当是 ErrUnauthorized，实际 %v", err)
	}
	if actor != (Actor{}) {
		t.Fatalf("无效会话不该返回调用者，实际 %+v", actor)
	}
}

// 封禁账号即使角色绑了权限也进不来：状态判定压过权限判定。
func TestAuthorizerRequirePermissionBannedAccount(t *testing.T) {
	account := Account{ID: 3, UserID: 4, Sub: "sub-3", Role: "admin", Status: "banned"}
	authz := NewAuthorizer(fakeSessions{accounts: map[string]Account{"sid": account}}, fakePermissions{allowed: true})

	actor, err := authz.RequirePermission(context.Background(), "sid", "demo.review")
	if !errors.Is(err, ErrAccountBanned) {
		t.Fatalf("封禁账号应当是 ErrAccountBanned，实际 %v", err)
	}
	if actor != (Actor{}) {
		t.Fatalf("封禁账号不该返回调用者，实际 %+v", actor)
	}
}

// Check 是可选权限路径的入口：调用方手里已经有账号（比如先判了「作者本人」），
// 不该为了一个权限键再查一次会话。没权限是一个正常答案，不是错误。
func TestAuthorizerCheck(t *testing.T) {
	t.Run("有权限", func(t *testing.T) {
		authz := NewAuthorizer(fakeSessions{}, fakePermissions{allowed: true})

		ok, err := authz.Check(context.Background(), "sub-7", "demo.review")
		if err != nil {
			t.Fatalf("有权限不该报错: %v", err)
		}
		if !ok {
			t.Fatalf("有权限应当回 true")
		}
	})

	t.Run("没有权限", func(t *testing.T) {
		authz := NewAuthorizer(fakeSessions{}, fakePermissions{allowed: false})

		ok, err := authz.Check(context.Background(), "sub-7", "demo.review")
		if err != nil {
			t.Fatalf("没权限是正常答案，不该报错: %v", err)
		}
		if ok {
			t.Fatalf("没权限应当回 false")
		}
	})
}

// 查权限的故障不能折成 false：可选路径会把它当成「不能看」，
// 于是一次数据库抖动就变成所有人的草稿打不开，日志里还什么都没有。
func TestAuthorizerCheckCheckerFailure(t *testing.T) {
	boom := errors.New("fake: 查权限失败")
	authz := NewAuthorizer(fakeSessions{}, fakePermissions{err: boom})

	ok, err := authz.Check(context.Background(), "sub-7", "demo.review")
	if !errors.Is(err, boom) {
		t.Fatalf("查权限的故障应当原样上抛，实际 %v", err)
	}
	if ok {
		t.Fatalf("故障不能被当成放行")
	}
}

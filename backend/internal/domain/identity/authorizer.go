package identity

import "context"

// Actor 是「已授权的调用者」。它是 handler 需要的最小集合，不是完整的 Account：
// 邮箱、展示名、等级与鉴权无关，多带一个字段就多一处「handler 顺手读了它」。
//
// 只由 Authorizer 从会话构造，不接受请求体自报——否则审计可以伪造。
// Status 这一轮没有任何代码读它；它是「暂停只读」这类分级策略的落点，
// 取值域以 标准对象 §ST-1 为唯一权威。
type Actor struct {
	AccountID int64
	UserID    int64
	Sub       string
	Role      string
	Status    string
}

// SessionReader 用会话 ID 换回账号。生产端是身份域的 *Service（它的 Me 就是这个签名），
// 单测用 fake。查不到、已过期、已吊销一律回 ErrUnauthorized——读的人不区分原因，
// 区分了等于告诉攻击者「这个 ID 曾经存在过」。
type SessionReader interface {
	Me(ctx context.Context, sessionID string) (Account, error)
}

// PermissionChecker 对某个 sub 查一个权限键。生产端适配 store 的授权查询，单测用 fake。
// 查询失败必须把错误交回去：折成 false 等于静默降权，而「静默放行」与「静默拒绝」
// 在这里是两个方向的事故。
type PermissionChecker interface {
	HasPermission(ctx context.Context, sub, permissionKey string) (bool, error)
}

// Authorizer 把「谁在调用、他此刻能做什么」收成一个入口。
//
// 它只判会话与权限，不碰 HTTP：cookie 怎么读、401/403 怎么映射属于传输层。
// 三个入口按「要不要会话」切分：
//   - Require：要会话；
//   - RequirePermission：要会话 + 一个权限键；
//   - Check：只要 sub + 一个权限键，给「作者本人，或持某权限」这类可选路径用。
type Authorizer struct {
	sessions    SessionReader
	permissions PermissionChecker
}

// NewAuthorizer 组装。sessions 与 permissions 都必须是已接线的实现；
// 「没接线」要回 503 是传输层的判定——那里才知道响应长什么样。
func NewAuthorizer(sessions SessionReader, permissions PermissionChecker) *Authorizer {
	return &Authorizer{sessions: sessions, permissions: permissions}
}

// Require 确认当前会话，返回已授权的调用者。
//
// 会话不存在与没带会话返回同一个错误：区分了就是给攻击者送信息。
func (a *Authorizer) Require(ctx context.Context, sessionID string) (Actor, error) {
	if sessionID == "" {
		return Actor{}, ErrUnauthorized
	}
	account, err := a.sessions.Me(ctx, sessionID)
	if err != nil {
		return Actor{}, err
	}
	if err := checkStatus(account.Status); err != nil {
		return Actor{}, err
	}
	return Actor{
		AccountID: account.ID,
		UserID:    account.UserID,
		Sub:       account.Sub,
		Role:      account.Role,
		Status:    account.Status,
	}, nil
}

// checkStatus 是「这个状态的账号还能不能以已授权身份进站」的唯一判定点。
// 取值域以 标准对象 §ST-1 为唯一权威，这里只挑出被拒的两个：
//
//   - banned（封禁）：回 ErrAccountBanned，与登录同一口径；
//   - deleted（已注销）：按未登录处理——注销之后不该再解析出一个人。
//
// suspended（暂停）**放行**：它是内容层面的处置，不是身份问题。这条是接口保证，
// 不是注释里的约定，由 TestAuthorizerRequireSuspendedAccount 钉住。
// pending / active 也放行：「待验证能不能登录」是登录流程的事，不是鉴权的事。
func checkStatus(status string) error {
	switch status {
	case "banned":
		return ErrAccountBanned
	case "deleted":
		return ErrUnauthorized
	}
	return nil
}

// RequirePermission 要求会话有效，并且这个账号持有 permissionKey。
//
// 顺序固定：先确认会话（状态判定在 Require 里），再查权限。没权限回 ErrForbidden；
// 权限查询失败原样上抛——不能降级成「没权限」，那是把故障说成拒绝。
func (a *Authorizer) RequirePermission(ctx context.Context, sessionID, permissionKey string) (Actor, error) {
	actor, err := a.Require(ctx, sessionID)
	if err != nil {
		return Actor{}, err
	}
	ok, err := a.Check(ctx, actor.Sub, permissionKey)
	if err != nil {
		return Actor{}, err
	}
	if !ok {
		return Actor{}, ErrForbidden
	}
	return actor, nil
}

// Check 只按 sub 查一个权限键，给「作者本人，或持某个权限」这类可选路径用：
// 调用方手里已经有账号，再走一次会话等于多查一次库。
//
// 没权限回 (false, nil)——「不允许」是一个正常的答案，不是错误。只有查询本身失败
// 才算错误，并且必须交回去：折成 false 就是把一次故障伪装成「没权限」。
//
// 错误不在这里再包一层：PermissionChecker 的实现已经带上了自己的上下文
// （生产端是「identity: 查权限失败: …」），叠加只会让日志里出现同一件事的两遍。
func (a *Authorizer) Check(ctx context.Context, sub, permissionKey string) (bool, error) {
	ok, err := a.permissions.HasPermission(ctx, sub, permissionKey)
	if err != nil {
		return false, err
	}
	return ok, nil
}

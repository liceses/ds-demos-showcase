package identity

// 治理端对外声明的权限键。
//
// 键的取值是**数据**，不是这里：种子写在 db/schema/20-governance.sql 的 permissions 表，
// 由 role_permissions 挂到角色上，语义登记在 标准对象 §EN-4。这几个常量回答的是
// 「治理端要用哪几个键」，不是「谁能拿到它」——角色的绑定是策略，可以改；键本身是字典，
// 加一个键要动标准对象与一条迁移。改一个值而没有配套迁移，端点会去查一个永远为空的键，
// 把「有权限」判成「没权限」，而那种改动在任何编译期检查里都合法。
//
// 为什么它们住在身份域：这六个键都由治理端（账号、审计、站点参数、分类词表）使用，
// 而那批端点的每一道门都经过本域的 Authorizer；键跟着门走，门只有一个出口。
// Authorizer 把它们当不透明字符串，不认识任何一个业务域。
const (
	// PermUserRead 读管理端账号列表。
	// 与 PermUserRole / PermUserStatus 分开：「能看到名单」与「能改名单上的人」是两件事，
	// 合成一个键的后果是「只想让人排查一下」就得把改账号的权力一起给出去。
	PermUserRead = "user.read"

	// PermUserRole 是改账号角色。与 PermUserStatus 分开：升一个人与让一个人下线是两种
	// 不同的权力，给出去容易，收回来难。
	PermUserRole = "user.role"

	// PermUserStatus 是改账号状态（暂停 / 封禁 / 恢复）。封禁会立刻吊销该账号的会话，
	// 所以它比改角色更接近「能不能让人立刻掉线」。
	PermUserStatus = "user.status"

	// PermAuditRead 是读审计（列表与单条）。审计是事后证据，只读——这个键不给任何写权力。
	PermAuditRead = "audit.read"

	// PermSettingWrite 是改站点参数。读也收在同一个键后面：参数表本身就写着全站的分页
	// 上限与保留天数，能看它就已经知道系统怎么配的。
	PermSettingWrite = "setting.write"

	// PermClassificationEdit 是改分类词表（label / description / sort）。
	// 键在治理端而不是作品域：分类词表是筛选与导航的公共词表，不是某一件作品的属性。
	PermClassificationEdit = "classification.edit"
)

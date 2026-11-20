package demo

// 作品域对外声明的权限键。
//
// 键的取值是**数据**，不是这里：种子写在 db/schema/20-governance.sql 与
// db/migrations/0011_demo_publish_permission.sql 里，由 role_permissions 挂到角色上
// （标准对象 §EN-4）。所以这几个常量回答的是「这个域要用哪几个键」，不是「键的取值是什么」——
// 改一个值必须同时有一条迁移，否则端点会去查一个永远为空的键，把「有权限」判成「没权限」。
//
// 它们住在作品域而不是传输层：一个键名说的是「这个域里的哪件事」。同一件事可以有
// 好几个端点（发布与渠道上架共用 demo.publish），键跟着事走，不跟着路由走。
const (
	// PermReview 是审核裁决（approve / reject）。它判的是「这份内容能不能对外」，
	// 也与 preview / revisions 的「作者本人，或持这个键」共用同一个词。
	PermReview = "demo.review"

	// PermPublish 是发布（draft → published + 落渠道行），渠道上架 / 撤下与它同一件事。
	// 与 PermReview 分开：审错是放进来一个坏作品，发错是把它挂到首页。
	PermPublish = "demo.publish"

	// PermFeatured 是精选池增删 / 排序。
	PermFeatured = "demo.featured"
)

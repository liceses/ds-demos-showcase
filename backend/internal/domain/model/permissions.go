package model

// PermImport 是模型目录导入的权限键：从上游目录（models.dev）预览 diff 并落库。
//
// 与 entity.edit 分开：前者管「把上游数据搬进来」，后者管「改一条已有实体」。
// 合成一个键的后果是「只想让人补档案」办不到。取值是数据，种子见
// db/migrations/0020_model_import_permission.sql（标准对象 §EN-4）。
const PermImport = "model.import"

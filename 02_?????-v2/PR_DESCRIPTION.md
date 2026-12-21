# v2 部署包与返修流程修复

## 更新内容

- 增加 `scripts/pack-deploy.js`，生成不包含本机业务数据、上传图片、测试素材、依赖和缓存的服务器部署包。
- 部署包保留受控的 `.env` 配置，并从配置重新生成只包含管理员、通道和系统设置的干净数据库。
- 增加 `scripts/migrate-v1.js`，支持复制 v1 的 `studio.db` 与 `uploads/` 到 v2，并利用 v2 启动时的兼容升级完成字段、角度和颜色版本迁移。
- 更新 `部署说明.md`，补充 v1 停机、备份、迁移、核对和回滚前备份流程。
- 工作台项目选择器支持分类导航、SKU 卡片和“暂不绑定产品”，创建后可再次绑定产品。
- 返修参考图支持从全部 SKU 中选取，并优先展示项目绑定的 SKU。

## 修复的 Bug

- 修复打开返修标注后，绘制或删除框选并关闭标注窗口时，项目条目被错误置为“返修中”且无法继续的问题。只有提交返修生图时才进入 fixing 阶段。
- 修复返修参考图只能从当前 SKU 选择的问题，允许选择团队图库中任意 SKU 的白底图。
- 修复空项目创建时必须绑定 SKU 的问题，允许先建项目后补绑产品。

## 验证

- `node --check scripts/pack-deploy.js`
- `node --check scripts/migrate-v1.js`
- `node --check server/index.js`
- `node --check public/js/pages/workbench.js`
- 实际生成部署压缩包并检查：不含 `测试素材`、`node_modules`、本机上传图片和运行库；包含干净 `data/studio.db`、迁移脚本与部署文档。

## 安全说明

服务器包按用户要求保留 `.env` 中的 API Key；`.env` 不提交 GitHub。部署包只能通过受控渠道传输，部署后应立即修改管理员密码并将 `.env` 权限设为 `600`。

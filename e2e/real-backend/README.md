# 真实隔离后端 P0 E2E harness（未实跑）

- 状态：**NOT_EXECUTED**。本目录提供可执行配置与 P0 用例骨架；受时间/隔离后端启动前置条件限制，本轮未启动 `news-insight` 临时实例实跑，**不能**把 mock E2E 结果当作真实联调通过。
- 配置：`playwright.real.config.ts`（默认 `playwright.config.ts` 不会收集 `*.real.ts`）。
- 安全门：必须 `REAL_E2E_ACK_ISOLATED=1` 且 `REAL_E2E_BACKEND_URL` 仅允许 `http://127.0.0.1:<port>` / `localhost`；禁止指向生产或远程地址。
- 前置条件（需在 WP7/隔离环境完成）：
  1. 临时 `INSIGHT_DATA_DIR` + 空 SQLite，合成种子数据；不挂载生产 `data/`、不读生产 `.env`。
  2. 启动本地 `uvicorn app.main:app --host 127.0.0.1 --port 18080`，关闭真实付费 LLM/embedding/worker（fake/off）。
  3. 准备合成普通用户与管理员账号（经隔离初始化命令创建），设置 `REAL_E2E_USERNAME/PASSWORD`。
  4. 运行：`REAL_E2E_ACK_ISOLATED=1 REAL_E2E_BACKEND_URL=http://127.0.0.1:18080 REAL_E2E_USERNAME=... REAL_E2E_PASSWORD=... npx playwright test -c playwright.real.config.ts`。
- 用例覆盖目标：登录/首页列表、搜索+详情、收藏服务端对账、普通用户管理员路由 403；后续补充 job 提交/状态与管理员 CRUD。
- 说明：当前用例为最小骨架，未在后端实跑验证选择器/种子数据契约；落地时需按隔离种子扩充并记录原始 JSON/截图日志到 `E:\news\.local\fast-release-2027-01-01\wp5\`。

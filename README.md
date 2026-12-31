# insight-web

「政策情报与项目申报智能助手」前端，基于 Vue 3 + TypeScript + Vite 构建。

本项目是 `news-insight` 分析服务的 Web 前端，提供政策与项目申报公告的分类浏览、信息检索、公告详情、申报清单、个性化推荐及管理控制台。

## 目录

- [功能特性](#功能特性)
- [技术栈](#技术栈)
- [环境要求](#环境要求)
- [快速开始](#快速开始)
- [常用脚本](#常用脚本)
- [页面与路由](#页面与路由)
- [项目结构](#项目结构)
- [测试](#测试)
- [构建与部署](#构建与部署)
- [贡献指南](#贡献指南)
- [相关项目](#相关项目)
- [许可证](#许可证)

## 功能特性

- **登录与权限**：账号密码登录、登录态持久化、路由登录守卫、管理员 / 普通用户角色权限、临时密码强制改密
- **首页总览**：今日新增、近 7 天高价值公告、待办申报事项、Top 10 个性化推荐，数据每 5 分钟自动刷新
- **分类浏览**：六大一级分类（项目申报 / 行业政策 / 人才申报 / 企业资质申报 / 资金补贴 / 其他）的统计与最新文章
- **信息检索**：关键词检索、分类 / 行业 / 来源 / 发布时间筛选、关键词相关度排序、高价值要素摘要
- **公告详情**：标签、抽取字段、申报准备清单、正文、原文链接
- **个人中心**：个人资料、收藏、浏览历史、个性化设置、搜索历史、修改密码
- **管理控制台**：统计看板、站点管理、账号管理、操作日志
- **消息通知**：通知列表、未读计数、已读 / 全部已读
- **响应式与无障碍**：桌面 / 移动端适配、键盘操作与语义化标签

## 技术栈

| 类别 | 技术 | 版本 |
|---|---|---|
| 框架 | Vue | 3.5 |
| 语言 | TypeScript | ~6.0 |
| 构建 | Vite（Rolldown） | 8.3 |
| 路由 | Vue Router | 4.5 |
| 状态管理 | Pinia | 3.0 |
| UI | Element Plus | 2.14 |
| HTTP | Axios | 1.21 |
| 可视化 | ECharts | 5.6 |
| 测试 | Vitest + @vue/test-utils + jsdom | 5.x |
| 规范 | ESLint / Stylelint / Prettier | — |

## 环境要求

- Node.js **22+**（Docker 构建镜像使用 `node:22-alpine`）
- npm（项目自带 `package-lock.json`，建议用 `npm ci`）
- Docker + Docker Compose v2（仅容器部署时需要）

## 快速开始

```bash
# 1. 安装依赖
npm ci

# 2. 复制环境变量模板并填写本地配置
cp .env.example .env.development.local

# 3. 启动开发服务器（默认 http://localhost:5173）
npm run dev
```

如果 5173 端口被占用，Vite 会自动换一个端口（如 5183），以终端输出为准。建议通过 `http://localhost:<端口>` 访问。

### 环境变量

| 变量 | 用途 | 默认值 | 暴露到浏览器 |
|---|---|---|---|
| `VITE_APP_TITLE` | 浏览器标题与页面标题后缀 | `Insight Web` | 是 |
| `VITE_API_BASE_URL` | 前端请求 API 的公共前缀 | `/api` | 是 |
| `VITE_BASE` | 部署子路径（构建参数，如 `/insight/`） | `/` | 是 |
| `INSIGHT_API_URL` | 开发服务器 `/api` 代理转发目标 | `http://127.0.0.1:8020` | 否 |
| `INSIGHT_API_KEY` | 开发代理 / Nginx 使用的 `X-API-Key` 请求头 | 空 | 否 |
| `WEB_INSIGHT_API_KEY` | 生产 compose 传入 Nginx 的匿名请求兜底服务 key（默认留空，不建议设置） | 空 | 否 |

> 只有 `VITE_` 前缀的变量会进入浏览器产物，**不要把任何密钥写进 VITE_ 变量**。本地密钥放在 `.env.development.local`（已被 `.gitignore` 忽略）。后端起服务时如果设置了 `INSIGHT_API_KEY` 而本地未配置，业务请求会返回 401。

## 常用脚本

| 命令 | 作用 |
|---|---|
| `npm run dev` | 启动 Vite 开发服务器（HMR） |
| `npm run build` | 类型检查（vue-tsc）并构建生产产物到 `dist/` |
| `npm run preview` | 本地预览生产构建 |
| `npm run typecheck` | 只做 TypeScript / Vue 类型检查 |
| `npm run lint` | ESLint 检查并自动修复 |
| `npm run lint:style` | Stylelint 检查样式 |
| `npm run format` / `npm run format:check` | Prettier 格式化 / 只检查 |
| `npm run test` | Vitest 单元测试 |
| `npm run test:watch` | Vitest 监听模式 |
| `npm run test:coverage` | 带覆盖率门槛的测试（行/函数/语句 ≥80%，分支 ≥75%） |

## 页面与路由

| 路由 | 页面 | 说明 | 需要登录 |
|---|---|---|---|
| `/login` | 登录 | 用户名 / 密码登录 | 否 |
| `/admin-login` | 管理员登录 | 管理员登录入口，复用登录组件 | 否 |
| `/` | 首页 | 概览卡片、待办申报、Top 10 推荐 | 是 |
| `/category` | 分类浏览 | 六大分类统计与分类文章 | 是 |
| `/search` | 信息检索 | 关键词检索；`?category=` 无关键词时为该类全部文章浏览 | 是 |
| `/article/:id` | 公告详情 | 标签、抽取字段、申报清单、正文 | 是 |
| `/profile` | 个人中心 | 资料、收藏、历史、设置、修改密码 | 是 |
| `/admin` | 管理控制台 | 统计看板、站点 / 账号管理、操作日志 | 仅管理员 |
| `/403` | 无访问权限 | 已登录但无权限的落地页 | 否 |
| 其他 | 404 | 兜底页 | 是 |

未登录访问受保护页面会重定向到 `/login?redirect=<原地址>`。路由定义与全局守卫在 `src/router/index.ts`。

## 项目结构

```text
insight-web/
├── src/
│   ├── api/           # 后端接口（Axios 统一封装：Token 注入、响应解包）
│   ├── components/    # 公共组件（导航、分页、卡片、空态、评分等）
│   ├── composables/   # 组合式函数（请求序号守卫、视口等）
│   ├── constants/     # 分类 / 来源常量
│   ├── router/        # 路由表与登录、角色守卫
│   ├── stores/        # Pinia 状态（auth）
│   ├── styles/        # 全局样式与设计 token
│   ├── utils/         # 日期、格式化、输入法、存储等工具
│   ├── views/         # 页面组件
│   ├── App.vue
│   └── main.ts
├── tests/             # Vitest 单元测试
├── deploy/nginx.conf.template  # Nginx 配置模板
├── Dockerfile         # Vite 构建 + Nginx 生产镜像
├── docker-compose.yml
├── vite.config.ts
└── vitest.config.ts
```

## 测试

```bash
npm run test            # 运行全部单元测试
npm run test:coverage   # 带覆盖率门槛
```

测试框架为 Vitest + @vue/test-utils + jsdom，用例位于 `tests/`。

## 构建与部署

### 本地构建

```bash
npm run build
npm run preview
```

### Docker + Nginx

```bash
docker compose build web
docker compose up -d web
```

- 默认 80 端口 301 跳转 443，并使用镜像内自签证书；生产环境请把证书挂载到 `/etc/nginx/certs`（`fullchain.pem` / `privkey.pem`）。
- Nginx 已配置 Gzip、`/assets` 一年 immutable 缓存、SPA history 回退，以及 `/api/` 到 `news-insight:8020` 的反向代理。
- 前端容器需加入后端的 Docker 网络（默认 `news-insight_default`，可通过 `INSIGHT_NETWORK` 覆盖）。
- 部署到子路径时使用构建参数：`VITE_BASE=/insight/`、`VITE_API_BASE_URL=/insight/api`。
- 生产 Nginx 模板（`deploy/nginx.conf.template`）对 `X-API-Key` 采用「客户端显式携带即透传」：浏览器请求不会在未登录时被自动注入服务 key；带 `Authorization` 的请求即使未带 `X-API-Key` 也不会回落到服务 key，避免过期/伪造 Bearer 被 Nginx 补成服务级凭据。
- 只有既无 `Authorization` 也无 `X-API-Key` 的请求，才会回落到 compose 传入的 `INSIGHT_API_KEY`（即 `WEB_INSIGHT_API_KEY`）。仓库 `docker-compose.yml` 把它默认设为空，因此默认部署不会给匿名请求注入服务级 key；只有显式设置 `WEB_INSIGHT_API_KEY` 的受信内网部署才会启用该兜底，直接暴露公网时务必保持为空。
- `INSIGHT_API_KEY` 会写进 Nginx 配置的双引号字符串，值里不要包含 `$`、`"`、`\`，否则渲染后的配置会被 Nginx 当成变量或转义而启动失败。

SPA 部署必须配置 history fallback，否则刷新子路由会 404：

```nginx
location / {
  try_files $uri $uri/ /index.html;
}
```

## 贡献指南

- 提交前依次运行：`npm run typecheck` → `npm run lint` → `npm run lint:style` → `npm test` → `npm run build`。
- 提交信息使用 Conventional Commits，commitlint 与 husky 钩子会校验；pre-commit 的 lint-staged 会自动跑 ESLint / Prettier / Stylelint。
- 从 `main` 拉分支：`feat/xxx`、`fix/xxx`、`docs/xxx`，通过 PR 合并。
- 只有 `VITE_` 前缀的环境变量会被打进浏览器产物，严禁把密钥写进去；不要用 `npm run dev -- --host` 暴露开发服务器（开发代理会注入后端 API Key）。

## 相关项目

- 后端分析服务：[Logic769/news-insight](https://github.com/Logic769/news-insight)
- 上游新闻爬虫：[Logic769/news-crawler](https://github.com/Logic769/news-crawler)

## 许可证

本仓库暂未声明开源许可证。

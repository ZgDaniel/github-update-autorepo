# Repo Patrol · 开源项目更新巡检工具

> 通过 AI 定期巡检服务器上部署的开源项目，自动对比 GitHub 最新版本，生成中文分析报告并推送通知。

![Node.js](https://img.shields.io/badge/Node.js-18%2B-green) ![License](https://img.shields.io/badge/license-MIT-blue)

## 功能特性

- **5 种版本检测方式**：二进制文件、Docker 镜像、Git Release、Git Commit、系统包
- **多版本合并分析**：自动获取本地版本到最新版本之间所有 Release Notes 并合并分析
- **AI 智能报告**：调用 OpenAI 兼容接口，生成详细中文 Markdown 巡检报告
- **多渠道通知**：支持飞书机器人、Telegram Bot、PushPlus、Server酱、Qmsg 酱
- **定时巡检**：可视化频率设置（每 N 小时 / 天 / 周），无需手写 cron 表达式
- **Web 管理面板**：单页应用，支持项目管理、AI 配置、通知配置、密码保护
- **轻量无依赖**：仅依赖 `node-cron`，使用原生 Node.js HTTP 模块，无框架

## 截图

> 日式暖色调 UI，适配移动端

| 巡检报告 | 项目管理 | 设置 |
|---------|---------|------|
| AI 生成的 Markdown 报告 | 增删改项目，一键启用/禁用 | AI / 通知 / 定时配置 |

## 快速开始

### 环境要求

- Node.js 18+
- （可选）Docker（用于检测 Docker 镜像更新）

### 安装

```bash
git clone https://github.com/YOUR_USERNAME/github-update-autorepo.git
cd github-update-autorepo
npm install
```

### 启动

```bash
node server.js
```

默认监听 `127.0.0.1:8088`，首次启动会在终端打印随机初始密码，登录后可在「设置」中修改。

可通过 `.env` 文件配置端口：

```env
PORT=8088
```

### systemd 部署（推荐）

```ini
# /etc/systemd/system/repo-patrol.service
[Unit]
Description=Repo Patrol
After=network.target

[Service]
Type=simple
User=YOUR_USER
WorkingDirectory=/path/to/repo-patrol
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now repo-patrol
```

### Nginx 反代（可选）

```nginx
server {
    listen 80;
    server_name your.domain.com;

    location / {
        proxy_pass http://127.0.0.1:8088;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

## 配置说明

所有配置均通过 Web 面板完成，持久化存储于 `config/` 目录（不会提交到 Git）。

### AI 配置

兼容任何 OpenAI 格式接口：

| 字段 | 说明 | 示例 |
|------|------|---------|
| Base URL | API 地址 | `https://api.openai.com/v1` |
| API Key | 密钥 | `sk-...` |
| 模型 | 模型 ID | `gpt-4o-mini` / `claude-3-5-haiku` |

### 通知渠道

| 渠道 | 所需配置 |
|------|----------|
| 飞书机器人 | Webhook URL |
| Telegram | Bot Token + Chat ID |
| PushPlus | Token |
| Server酱 | SendKey |
| Qmsg 酱 | Key |

### 项目检测类型

| 类型 | 适用场景 | 必填字段 |
|------|---------|----------|
| `binary` | 直接运行的二进制程序 | `versionCmd`（获取版本的 shell 命令） |
| `docker` | Docker 容器（digest 对比） | `image`、`registry`（dockerhub / ghcr.io）|
| `git-release` | 本地 git clone + 有 Release | `localPath` |
| `git-commit` | 本地 git clone + 无 Release | `localPath`、`branch` |
| `system` | 系统包（apt/brew 等安装） | `versionCmd` |

下载巡检单模板：访问 `/api/template`（无需登录）获取 `.md` 格式字段说明文档。

## 项目结构

```
repo-patrol/
├── server.js        # HTTP 服务器、认证、API 路由、定时任务
├── checker.js       # 版本检测引擎（5 种类型）
├── ai.js            # AI 报告生成（完整报告 + 精简通知）
├── public/
│   ├── index.html   # 单页应用
│   ├── app.js       # 前端逻辑
│   └── style.css    # 日式暖色调样式
├── config/          # 运行时配置（.gitignore 忽略）
│   ├── auth.json
│   ├── projects.json
│   ├── ai.json
│   ├── notify.json
│   └── schedule.json
├── data/            # 巡检报告数据（.gitignore 忽略）
├── logs/            # 运行日志（.gitignore 忽略）
└── .env             # 可选端口配置（.gitignore 忽略）
```

## 通知示例

```
发现 2 个项目有更新，8 个项目均为最新版本。

Xray v1.8.10 → v1.8.24
本次跨越 14 个版本，主要变更：新增 XUDP 全锥 NAT 支持、修复 Vision 流控内存泄露问题、优化 TCP 连接处理性能。

Vaultwarden v1.31.0 → v1.32.0
新增 WebAuthn 登录支持、修复邮件发送 TLS 兼容性问题。

已是最新：CPA后端、CPA前端、Grok2API、Tailscale、ServerBox、CPACleaner、Cursor2API、mihomo
```

## License

MIT

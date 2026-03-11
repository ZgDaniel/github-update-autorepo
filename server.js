const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cron = require('node-cron');
const { checkAll } = require('./checker');
const { generateReport, fetchModels } = require('./ai');

// ── 加载 .env ──────────────────────────────────────────────
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (m && !process.env[m[1].trim()]) process.env[m[1].trim()] = m[2].trim();
  }
}

const PORT = parseInt(process.env.PORT) || 8088;
const PUBLIC_DIR = path.join(__dirname, 'public');
const CONFIG_DIR = path.join(__dirname, 'config');
const DATA_DIR = path.join(__dirname, 'data');
const LOGS_DIR = path.join(__dirname, 'logs');

fs.mkdirSync(CONFIG_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(LOGS_DIR, { recursive: true });

// ── 日志 ──────────────────────────────────────────────────
const LOG_FILE = path.join(LOGS_DIR, 'patrol.log');
function log(level, msg, data = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...data }) + '\n';
  try {
    try {
      if (fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) {
        const old = LOG_FILE.replace('.log', '.old.log');
        try { fs.unlinkSync(old); } catch {}
        fs.renameSync(LOG_FILE, old);
      }
    } catch {}
    fs.appendFileSync(LOG_FILE, line);
  } catch {}
}

// ── 配置读写 ───────────────────────────────────────────────
function readJSON(file, def) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return def;
}
function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// ── Auth ──────────────────────────────────────────────────
const AUTH_FILE = path.join(CONFIG_DIR, 'auth.json');
const TOKENS = new Map(); // token -> expiry

function loadAuth() {
  const auth = readJSON(AUTH_FILE, null);
  if (auth && auth.password) return auth;
  const pw = crypto.randomBytes(8).toString('hex');
  const config = { password: pw, mustChange: true };
  writeJSON(AUTH_FILE, config);
  log('INFO', 'generated_password', { password: pw });
  console.log(`\n初始密码：${pw}\n`);
  return config;
}

function checkToken(req) {
  const auth = req.headers['authorization'] || '';
  const token = auth.replace('Bearer ', '').trim();
  if (!token) return false;
  const expiry = TOKENS.get(token);
  if (!expiry || Date.now() > expiry) { TOKENS.delete(token); return false; }
  return true;
}

// ── 配置文件路径 ───────────────────────────────────────────
const PROJECTS_FILE = path.join(CONFIG_DIR, 'projects.json');
const NOTIFY_FILE = path.join(CONFIG_DIR, 'notify.json');
const AI_FILE = path.join(CONFIG_DIR, 'ai.json');
const SCHEDULE_FILE = path.join(CONFIG_DIR, 'schedule.json');
const REPORT_FILE = path.join(DATA_DIR, 'report.json');

// 默认项目列表（示例，按实际情况修改）
const DEFAULT_PROJECTS = [
  { id: 'cpa-backend', name: 'CPA 后端', type: 'binary', repo: 'router-for-me/CLIProxyAPI', versionCmd: "strings /opt/apps/CPA-backend/cli-proxy-api | grep -E '^v[0-9]+\\.[0-9]+\\.[0-9]+$' | head -1", enabled: true },
  { id: 'cpa-panel', name: 'CPA 前端', type: 'git-commit', repo: 'router-for-me/Cli-Proxy-API-Management-Center', localPath: '/opt/apps/CPA-panel', branch: 'main', enabled: true },
  { id: 'grok2api', name: 'Grok2API', type: 'docker', repo: 'chenyme/grok2api', registry: 'ghcr.io', image: 'ghcr.io/chenyme/grok2api:latest', enabled: true },
  { id: 'xray', name: 'Xray', type: 'binary', repo: 'XTLS/Xray-core', versionCmd: "/usr/local/bin/xray version 2>&1 | head -1 | awk '{print $2}' | sed 's/^/v/'", enabled: true },
  { id: 'vaultwarden', name: 'Vaultwarden', type: 'docker', repo: 'dani-garcia/vaultwarden', registry: 'dockerhub', image: 'vaultwarden/server:latest', enabled: true },
  { id: 'tailscale', name: 'Tailscale', type: 'system', repo: 'tailscale/tailscale', versionCmd: "tailscale version 2>&1 | head -1 | awk '{print $1}' | sed 's/^/v/'", enabled: true },
  { id: 'serverbox', name: 'ServerBox', type: 'git-release', repo: 'lollipopkit/flutter_server_box', localPath: '/opt/apps/severbox', enabled: true },
  { id: 'cpacleaner', name: 'CPACleaner', type: 'git-release', repo: 'HsMirage/CliproxyAccountCleaner', localPath: '/opt/apps/cpacleaner', enabled: true },
  { id: 'cursor2api', name: 'Cursor2API', type: 'git-release', repo: '7836246/cursor2api', localPath: '/opt/apps/cursor2api', enabled: true },
  { id: 'mihomo', name: 'mihomo', type: 'binary', repo: 'MetaCubeX/mihomo', versionCmd: "/usr/local/bin/mihomo -v 2>&1 | head -1 | grep -oE 'v[0-9]+\\.[0-9]+\\.[0-9]+'", enabled: true },
];

function loadProjects() {
  return readJSON(PROJECTS_FILE, DEFAULT_PROJECTS);
}

// ── 通知 ──────────────────────────────────────────────────
const https = require('https');

function maskStr(s) {
  if (!s || s.length <= 8) return s ? '****' : '';
  return s.slice(0, 4) + '****' + s.slice(-4);
}

function sendNotification(title, content) {
  const cfg = readJSON(NOTIFY_FILE, { provider: 'off' });
  if (!cfg.provider || cfg.provider === 'off') return Promise.resolve({ ok: true, skipped: true });
  // 组合消息体：title 为空则只发 content
  const fullText = (title && content) ? `${title}\n\n${content}` : (content || title || '');
  return new Promise((resolve) => {
    let url, data, isForm = false;
    switch (cfg.provider) {
      case 'pushplus':
        if (!cfg.pushplus?.token) return resolve({ ok: false, error: 'token 未配置' });
        url = 'https://www.pushplus.plus/send';
        data = JSON.stringify({ token: cfg.pushplus.token, title: title || 'Repo Patrol', content, template: 'txt' });
        break;
      case 'telegram':
        if (!cfg.telegram?.botToken || !cfg.telegram?.chatId) return resolve({ ok: false, error: 'botToken 或 chatId 未配置' });
        url = `https://api.telegram.org/bot${cfg.telegram.botToken}/sendMessage`;
        data = JSON.stringify({ chat_id: cfg.telegram.chatId, text: fullText });
        break;
      case 'serverchan':
        if (!cfg.serverchan?.sendKey) return resolve({ ok: false, error: 'sendKey 未配置' });
        url = `https://sctapi.ftqq.com/${cfg.serverchan.sendKey}.send`;
        data = JSON.stringify({ title: title || 'Repo Patrol', desp: content });
        break;
      case 'feishu':
        if (!cfg.feishu?.webhook) return resolve({ ok: false, error: 'webhook 未配置' });
        url = cfg.feishu.webhook;
        data = JSON.stringify({ msg_type: 'text', content: { text: fullText } });
        break;
      case 'qqbot':
        if (!cfg.qqbot?.qmsgKey) return resolve({ ok: false, error: 'qmsgKey 未配置' });
        url = `https://qmsg.zendee.cn/send/${cfg.qqbot.qmsgKey}`;
        data = `msg=${encodeURIComponent(fullText)}`;
        isForm = true;
        break;
      default:
        return resolve({ ok: false, error: `未知渠道: ${cfg.provider}` });
    }
    const parsed = new URL(url);
    const req = https.request(parsed, {
      method: 'POST',
      headers: {
        'Content-Type': isForm ? 'application/x-www-form-urlencoded' : 'application/json',
        'Content-Length': Buffer.byteLength(data),
      },
    }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode }));
    });
    req.on('error', (e) => resolve({ ok: false, error: e.message }));
    req.write(data);
    req.end();
  });
}

// ── 巡检状态 ───────────────────────────────────────────────
let patrolStatus = { running: false, lastRun: null, lastDuration: null };

async function runPatrol() {
  if (patrolStatus.running) return { error: '巡检正在进行中' };
  patrolStatus.running = true;
  const start = Date.now();
  const checkTime = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
  log('INFO', 'patrol_start');

  try {
    const projects = loadProjects();
    const results = await checkAll(projects);
    log('INFO', 'patrol_check_done', { total: results.length, updated: results.filter(r=>r.updated).length, failed: results.filter(r=>r.error).length });

    const aiCfg = readJSON(AI_FILE, {});
    log('INFO', 'ai_call_start', { model: aiCfg.model, baseUrl: aiCfg.baseUrl });
    // 临时记录 prompt 用于调试
    const { report, notifyText, success: aiSuccess, error: aiError, prompt: aiPrompt } = await generateReport(results, aiCfg, checkTime);
    log('INFO', 'ai_call_done', { success: aiSuccess, aiError, reportLen: report?.length, notifyLen: notifyText?.length, promptLen: aiPrompt?.length });
    log('DEBUG', 'report_preview', { preview: report?.slice(0, 200) });

    const reportData = {
      checkTime,
      duration: Date.now() - start,
      results,
      report,
      updatedCount: results.filter((r) => r.updated).length,
      failedCount: results.filter((r) => r.error).length,
    };
    writeJSON(REPORT_FILE, reportData);

    // 通知
    const scheduleCfg = readJSON(SCHEDULE_FILE, { notifyOnClean: true });
    const hasUpdates = reportData.updatedCount > 0;
    if (hasUpdates) {
      await sendNotification('', notifyText || `发现 ${reportData.updatedCount} 个项目有更新`);
    } else if (scheduleCfg.notifyOnClean) {
      await sendNotification('', `${checkTime} 巡检完成，所有 ${results.length} 个项目均为最新版本。`);
    }

    patrolStatus.running = false;
    patrolStatus.lastRun = checkTime;
    patrolStatus.lastDuration = Date.now() - start;
    log('INFO', 'patrol_done', { duration: patrolStatus.lastDuration, updated: reportData.updatedCount });
    return reportData;
  } catch (e) {
    patrolStatus.running = false;
    log('ERROR', 'patrol_error', { error: e.message });
    throw e;
  }
}

// ── 定时任务 ───────────────────────────────────────────────
let cronJob = null;

function startCron() {
  const cfg = readJSON(SCHEDULE_FILE, { cron: '0 9 * * *', enabled: false });
  if (cronJob) { cronJob.stop(); cronJob = null; }
  if (cfg.enabled && cfg.cron) {
    try {
      cronJob = cron.schedule(cfg.cron, () => {
        log('INFO', 'cron_trigger');
        runPatrol().catch((e) => log('ERROR', 'cron_patrol_error', { error: e.message }));
      }, { timezone: 'Asia/Shanghai' });
      log('INFO', 'cron_started', { cron: cfg.cron });
    } catch (e) {
      log('WARN', 'cron_invalid', { error: e.message });
    }
  }
}

// ── HTTP 服务 ──────────────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

function send(res, status, data, ct = 'application/json') {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': ct, 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve({}); } });
    req.on('error', reject);
  });
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://localhost`);
  const pathname = url.pathname;
  const method = req.method;

  // 登录
  if (pathname === '/api/login' && method === 'POST') {
    const body = await readBody(req);
    const auth = loadAuth();
    if (body.password !== auth.password) return send(res, 401, { error: '密码错误' });
    const token = crypto.randomBytes(24).toString('hex');
    TOKENS.set(token, Date.now() + 24 * 3600 * 1000);
    return send(res, 200, { token, mustChange: auth.mustChange });
  }

  // 静态文件（登录页不需要 token）
  if (!pathname.startsWith('/api/')) {
    let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
    if (!filePath.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'Forbidden' });
    try {
      const data = fs.readFileSync(filePath);
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      return res.end(data);
    } catch {
      // 回退到 index.html（SPA 路由）
      try {
        const data = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(data);
      } catch { return send(res, 404, { error: 'Not Found' }); }
    }
  }

  // 以下 API 需要 token（模板下载除外）
  if (pathname === '/api/template') {
    // 模板下载无需登录，继续往下处理
  } else if (!checkToken(req)) {
    return send(res, 401, { error: '未登录或会话已过期' });
  }

  // 登出
  if (pathname === '/api/logout' && method === 'POST') {
    const token = (req.headers['authorization'] || '').replace('Bearer ', '').trim();
    TOKENS.delete(token);
    return send(res, 200, { ok: true });
  }

  // 修改密码
  if (pathname === '/api/config/password' && method === 'POST') {
    const body = await readBody(req);
    if (!body.password || body.password.length < 8) return send(res, 400, { error: '密码至少 8 位' });
    const auth = loadAuth();
    auth.password = body.password;
    auth.mustChange = false;
    writeJSON(AUTH_FILE, auth);
    TOKENS.clear();
    return send(res, 200, { ok: true });
  }

  // 巡检报告
  if (pathname === '/api/report' && method === 'GET') {
    const report = readJSON(REPORT_FILE, null);
    return send(res, 200, { report, status: patrolStatus });
  }

  // 手动触发巡检
  if (pathname === '/api/patrol' && method === 'POST') {
    if (patrolStatus.running) return send(res, 409, { error: '巡检正在进行中' });
    runPatrol().catch((e) => log('ERROR', 'manual_patrol_error', { error: e.message }));
    return send(res, 200, { ok: true, message: '巡检已启动' });
  }

  // 巡检状态
  if (pathname === '/api/patrol/status' && method === 'GET') {
    return send(res, 200, patrolStatus);
  }

  // 项目列表
  if (pathname === '/api/projects' && method === 'GET') {
    return send(res, 200, loadProjects());
  }

  if (pathname === '/api/projects' && method === 'POST') {
    const body = await readBody(req);
    if (!body.id || !body.name || !body.type || !body.repo) return send(res, 400, { error: '缺少必要字段' });
    const projects = loadProjects();
    if (projects.find((p) => p.id === body.id)) return send(res, 409, { error: 'ID 已存在' });
    projects.push(body);
    writeJSON(PROJECTS_FILE, projects);
    return send(res, 200, { ok: true });
  }

  const projMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (projMatch) {
    const id = decodeURIComponent(projMatch[1]);
    const projects = loadProjects();
    const idx = projects.findIndex((p) => p.id === id);
    if (method === 'PUT') {
      const body = await readBody(req);
      if (idx === -1) return send(res, 404, { error: '项目不存在' });
      projects[idx] = { ...projects[idx], ...body, id };
      writeJSON(PROJECTS_FILE, projects);
      return send(res, 200, { ok: true });
    }
    if (method === 'DELETE') {
      if (idx === -1) return send(res, 404, { error: '项目不存在' });
      projects.splice(idx, 1);
      writeJSON(PROJECTS_FILE, projects);
      return send(res, 200, { ok: true });
    }
  }

  // 从 md 导入项目
  if (pathname === '/api/projects/import' && method === 'POST') {
    try {
      writeJSON(PROJECTS_FILE, DEFAULT_PROJECTS);
      return send(res, 200, { ok: true, count: DEFAULT_PROJECTS.length });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }

  // AI 配置
  if (pathname === '/api/config/ai' && method === 'GET') {
    const cfg = readJSON(AI_FILE, {});
    return send(res, 200, { baseUrl: cfg.baseUrl || '', apiKey: maskStr(cfg.apiKey), model: cfg.model || '' });
  }

  if (pathname === '/api/config/ai' && method === 'POST') {
    const body = await readBody(req);
    const existing = readJSON(AI_FILE, {});
    writeJSON(AI_FILE, {
      baseUrl: body.baseUrl || existing.baseUrl || '',
      model: body.model || existing.model || '',
      apiKey: (body.apiKey && !body.apiKey.includes('****')) ? body.apiKey : (existing.apiKey || ''),
    });
    return send(res, 200, { ok: true });
  }

  // 拉取可用模型
  if (pathname === '/api/config/ai/models' && method === 'POST') {
    const body = await readBody(req);
    const existing = readJSON(AI_FILE, {});
    const baseUrl = body.baseUrl || existing.baseUrl;
    const apiKey = (body.apiKey && !body.apiKey.includes('****')) ? body.apiKey : existing.apiKey;
    if (!baseUrl || !apiKey) return send(res, 400, { error: '需要 baseUrl 和 apiKey' });
    try {
      const models = await fetchModels(baseUrl, apiKey);
      return send(res, 200, { models });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }

  // 通知配置
  if (pathname === '/api/config/notify' && method === 'GET') {
    const cfg = readJSON(NOTIFY_FILE, { provider: 'off' });
    return send(res, 200, {
      provider: cfg.provider,
      pushplus: { token: maskStr(cfg.pushplus?.token) },
      telegram: { botToken: maskStr(cfg.telegram?.botToken), chatId: cfg.telegram?.chatId || '' },
      serverchan: { sendKey: maskStr(cfg.serverchan?.sendKey) },
      feishu: { webhook: maskStr(cfg.feishu?.webhook) },
      qqbot: { qmsgKey: maskStr(cfg.qqbot?.qmsgKey) },
    });
  }

  if (pathname === '/api/config/notify' && method === 'POST') {
    const body = await readBody(req);
    const existing = readJSON(NOTIFY_FILE, {});
    const unmasked = (newVal, oldVal) => (newVal && !newVal.includes('****')) ? newVal : (oldVal || '');
    writeJSON(NOTIFY_FILE, {
      provider: body.provider || 'off',
      pushplus: { token: unmasked(body.pushplus?.token, existing.pushplus?.token) },
      telegram: { botToken: unmasked(body.telegram?.botToken, existing.telegram?.botToken), chatId: body.telegram?.chatId || existing.telegram?.chatId || '' },
      serverchan: { sendKey: unmasked(body.serverchan?.sendKey, existing.serverchan?.sendKey) },
      feishu: { webhook: unmasked(body.feishu?.webhook, existing.feishu?.webhook) },
      qqbot: { qmsgKey: unmasked(body.qqbot?.qmsgKey, existing.qqbot?.qmsgKey) },
    });
    return send(res, 200, { ok: true });
  }

  // 测试通知
  if (pathname === '/api/config/notify/test' && method === 'POST') {
    try {
      const result = await sendNotification('Repo Patrol 测试', '通知配置测试成功！');
      return send(res, 200, result);
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }

  // 定时计划
  if (pathname === '/api/config/schedule' && method === 'GET') {
    return send(res, 200, readJSON(SCHEDULE_FILE, { cron: '0 9 * * *', enabled: false, notifyOnClean: true }));
  }

  if (pathname === '/api/config/schedule' && method === 'POST') {
    const body = await readBody(req);
    if (body.cron && !cron.validate(body.cron)) return send(res, 400, { error: 'cron 表达式无效' });
    writeJSON(SCHEDULE_FILE, body);
    startCron();
    return send(res, 200, { ok: true });
  }

  // 下载巡检单模板（无需登录）
  if (pathname === '/api/template' && method === 'GET') {
    const template = `# 项目更新巡检单模板

## 字段说明

| 字段 | 说明 | 必填 |
|------|------|------|
| id | 唯一标识，英文小写+连字符 | 是 |
| name | 项目显示名称 | 是 |
| type | 类型：binary / docker / git-release / git-commit / system | 是 |
| repo | GitHub 仓库，格式 owner/repo | 是 |
| versionCmd | 本地版本检测命令（binary/system 必填） | 条件必填 |
| localPath | 本地项目路径（git-release/git-commit 必填） | 条件必填 |
| image | Docker 镜像地址（docker 必填） | 条件必填 |
| registry | 镜像仓库：dockerhub / ghcr.io（docker 必填） | 条件必填 |
| branch | Git 分支（git-commit 可选，默认 main） | 否 |
| enabled | 是否启用巡检：true / false | 否（默认 true）|

---

## 类型说明

### binary（二进制文件）
适用于直接运行的二进制程序，通过执行命令获取版本号，对比 GitHub Releases 最新版本。

示例：
\`\`\`
id: xray
name: Xray
type: binary
repo: XTLS/Xray-core
versionCmd: /Xray/xray version 2>&1 | head -1 | awk '{print $2}' | sed 's/^/v/'
\`\`\`

### docker（Docker 镜像）
通过对比本地镜像 digest 与远端 digest 判断是否有更新。

示例：
\`\`\`
id: vaultwarden
name: Vaultwarden
type: docker
repo: dani-garcia/vaultwarden
image: vaultwarden/server:latest
registry: dockerhub
\`\`\`

### git-release（Git 仓库 + Release）
适用于本地 git clone 的项目，对比本地 tag 与 GitHub 最新 Release tag。

示例：
\`\`\`
id: cpacleaner
name: CPACleaner
type: git-release
repo: HsMirage/CliproxyAccountCleaner
localPath: /home/cc-dan/cc/cpacleaner
\`\`\`

### git-commit（Git 仓库 + Commit）
适用于没有 Release 的项目，对比本地 HEAD commit 与远端最新 commit。

示例：
\`\`\`
id: my-panel
name: 我的面板
type: git-commit
repo: owner/repo
localPath: /home/cc-dan/cc/my-panel
branch: main
\`\`\`

### system（系统包）
与 binary 相同，通过命令获取版本，对比 GitHub Releases。

示例：
\`\`\`
id: tailscale
name: Tailscale
type: system
repo: tailscale/tailscale
versionCmd: tailscale version 2>&1 | head -1 | awk '{print $1}' | sed 's/^/v/'
\`\`\`

---

## 填写示例（在前端「添加项目」中按此填写）

| id | name | type | repo | versionCmd / localPath / image |
|----|------|------|------|--------------------------------|
| my-app | My App | binary | owner/my-app | /usr/local/bin/myapp --version \| grep -oE 'v[0-9.]+' |
| my-docker | My Docker | docker | owner/my-docker | image: owner/my-docker:latest, registry: dockerhub |
| my-git | My Git | git-release | owner/my-git | localPath: /home/cc-dan/cc/my-git |
`;
    const buf = Buffer.from(template, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': 'attachment; filename="patrol-template.md"',
      'Content-Length': buf.length,
    });
    return res.end(buf);
  }

  return send(res, 404, { error: 'Not Found' });
}

// ── 启动 ───────────────────────────────────────────────────
loadAuth();
startCron();

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((e) => {
    log('ERROR', 'request_error', { url: req.url, error: e.message });
    try { send(res, 500, { error: '服务器内部错误' }); } catch {}
  });
});

server.listen(PORT, '127.0.0.1', () => {
  log('INFO', 'server_start', { port: PORT });
  console.log(`Repo Patrol 运行中：http://127.0.0.1:${PORT}`);
});
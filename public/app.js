'use strict';

// ── 状态 ─────────────────────────────────────────────────
let token = localStorage.getItem('rp_token') || '';
let statusPollTimer = null;

// ── 工具 ─────────────────────────────────────────────────
async function api(method, path, body) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (token) opts.headers['Authorization'] = 'Bearer ' + token;
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(path, opts);
  const data = await res.json();
  if (res.status === 401 && path !== '/api/login') { logout(); return null; }
  return { ok: res.ok, status: res.status, data };
}

function show(id) { document.getElementById(id).classList.remove('hidden'); }
function hide(id) { document.getElementById(id).classList.add('hidden'); }
function showPage(id) {
  ['login-page', 'change-pw-page', 'main-page'].forEach((p) => {
    document.getElementById(p).classList.add('hidden');
  });
  show(id);
}

function setMsg(id, msg, isError) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.style.color = isError ? 'var(--danger)' : 'var(--success)';
  if (msg) setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, 3000);
}

// ── 简单 Markdown 渲染 ────────────────────────────────────
function renderMd(text) {
  if (!text) return '';
  let html = text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/^### (.+)$/gm, '<h3>$1</h3>')
    .replace(/^## (.+)$/gm, '<h2>$1</h2>')
    .replace(/^# (.+)$/gm, '<h1>$1</h1>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>')
    .replace(/^- (.+)$/gm, '<li>$1</li>')
    .replace(/(<li>.*<\/li>\n?)+/g, (m) => '<ul>' + m + '</ul>')
    .replace(/\n\n/g, '</p><p>')
    .replace(/\n/g, '<br>');
  return '<p>' + html + '</p>';
}

// ── 登录 ─────────────────────────────────────────────────
document.getElementById('login-btn').addEventListener('click', doLogin);
document.getElementById('login-password').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doLogin();
});

async function doLogin() {
  const pw = document.getElementById('login-password').value.trim();
  if (!pw) return;
  const btn = document.getElementById('login-btn');
  btn.disabled = true;
  const r = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: pw }),
  });
  btn.disabled = false;
  const data = await r.json();
  if (!r.ok) {
    document.getElementById('login-error').textContent = data.error || '登录失败';
    return;
  }
  token = data.token;
  localStorage.setItem('rp_token', token);
  if (data.mustChange) showPage('change-pw-page');
  else enterMain();
}

// ── 改密 ─────────────────────────────────────────────────
document.getElementById('change-pw-btn').addEventListener('click', async () => {
  const pw = document.getElementById('new-pw').value;
  const pw2 = document.getElementById('confirm-pw').value;
  if (pw.length < 8) { document.getElementById('change-pw-error').textContent = '密码至少 8 位'; return; }
  if (pw !== pw2) { document.getElementById('change-pw-error').textContent = '两次密码不一致'; return; }
  const r = await api('POST', '/api/config/password', { password: pw });
  if (r && r.ok) {
    token = ''; localStorage.removeItem('rp_token');
    showPage('login-page');
    const errEl = document.getElementById('login-error');
    errEl.style.color = 'var(--success)';
    errEl.textContent = '密码已修改，请重新登录';
  } else {
    document.getElementById('change-pw-error').textContent = r?.data?.error || '修改失败';
  }
});

// ── 登出 ─────────────────────────────────────────────────
document.getElementById('logout-btn').addEventListener('click', async () => {
  await api('POST', '/api/logout');
  logout();
});

function logout() {
  token = ''; localStorage.removeItem('rp_token');
  clearInterval(statusPollTimer);
  showPage('login-page');
}

// ── 主界面入口 ────────────────────────────────────────────
function enterMain() {
  showPage('main-page');
  loadReport();
  loadProjects();
  loadSettings();
  startStatusPoll();
}

// ── Tab 切换 ──────────────────────────────────────────────
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach((c) => {
      c.classList.remove('active');
      c.classList.add('hidden');
    });
    btn.classList.add('active');
    const target = document.getElementById('tab-' + btn.dataset.tab);
    target.classList.remove('hidden');
    target.classList.add('active');
  });
});

// ── 巡检报告 ──────────────────────────────────────────────
async function loadReport() {
  const r = await api('GET', '/api/report');
  if (!r) return;
  const { report, status } = r.data;
  updateStatusBar(status);
  if (report) {
    document.getElementById('report-meta').textContent =
      `上次巡检：${report.checkTime}  |  耗时 ${(report.duration / 1000).toFixed(1)}s  |  发现更新 ${report.updatedCount} 个`;
    document.getElementById('report-content').innerHTML = renderMd(report.report);
  }
}

document.getElementById('patrol-btn').addEventListener('click', async () => {
  const btn = document.getElementById('patrol-btn');
  btn.disabled = true;
  const r = await api('POST', '/api/patrol');
  if (r && r.ok) {
    show('patrol-status-bar');
  } else {
    alert(r?.data?.error || '启动失败');
    btn.disabled = false;
  }
});

function startStatusPoll() {
  clearInterval(statusPollTimer);
  statusPollTimer = setInterval(async () => {
    const r = await api('GET', '/api/patrol/status');
    if (!r) return;
    updateStatusBar(r.data);
    if (!r.data.running) {
      document.getElementById('patrol-btn').disabled = false;
      hide('patrol-status-bar');
      loadReport();
    }
  }, 3000);
}

function updateStatusBar(status) {
  if (!status) return;
  if (status.running) {
    show('patrol-status-bar');
    document.getElementById('patrol-btn').disabled = true;
  } else {
    hide('patrol-status-bar');
    document.getElementById('patrol-btn').disabled = false;
  }
}

// ── 项目管理 ──────────────────────────────────────────────
async function loadProjects() {
  const r = await api('GET', '/api/projects');
  if (!r || !r.ok) return;
  renderProjects(r.data);
}

function renderProjects(projects) {
  const el = document.getElementById('projects-list');
  if (!projects.length) {
    el.innerHTML = '<p class="placeholder-text">暂无项目，点击「从巡检单导入」初始化默认项目列表</p>';
    return;
  }
  el.innerHTML = projects.map((p) => `
    <div class="project-card ${p.enabled === false ? 'proj-disabled' : ''}">
      <div class="proj-info">
        <div class="proj-name">
          <span class="tag tag-${p.type}">${p.type}</span>
          &nbsp;${p.name}
        </div>
        <div class="proj-meta">${p.repo}${p.image ? ' &middot; ' + p.image : ''}${p.versionCmd ? ' &middot; <code>' + p.versionCmd.slice(0, 50) + (p.versionCmd.length > 50 ? '&hellip;' : '') + '</code>' : ''}</div>
      </div>
      <div class="project-actions">
        <label class="toggle-label" title="${p.enabled === false ? '点击启用' : '点击禁用'}">
          <input type="checkbox" class="proj-toggle" data-id="${p.id}" ${p.enabled === false ? '' : 'checked'}>
          <span class="toggle-track"></span>
        </label>
        <button class="btn btn-ghost" onclick="editProject('${p.id}')">编辑</button>
        <button class="btn btn-danger" onclick="deleteProject('${p.id}')">删除</button>
      </div>
    </div>
  `).join('');
  // 绑定开关事件
  el.querySelectorAll('.proj-toggle').forEach((chk) => {
    chk.addEventListener('change', async () => {
      const id = chk.dataset.id;
      const r = await api('GET', '/api/projects');
      if (!r) return;
      const p = r.data.find((x) => x.id === id);
      if (!p) return;
      await api('PUT', '/api/projects/' + encodeURIComponent(id), { ...p, enabled: chk.checked });
      loadProjects();
    });
  });
}

document.getElementById('import-btn').addEventListener('click', async () => {
  if (!confirm('将用默认项目列表覆盖当前配置，确认导入？')) return;
  const r = await api('POST', '/api/projects/import');
  if (r && r.ok) {
    await loadProjects();
    alert('已导入 ' + r.data.count + ' 个默认项目');
  } else {
    alert(r?.data?.error || '导入失败');
  }
});

document.getElementById('add-project-btn').addEventListener('click', () => openModal(null));

let editingId = null;

function openModal(project) {
  editingId = project ? project.id : null;
  document.getElementById('modal-title').textContent = project ? '编辑项目' : '添加项目';
  document.getElementById('proj-id').value = project?.id || '';
  document.getElementById('proj-id').disabled = !!project;
  document.getElementById('proj-name').value = project?.name || '';
  document.getElementById('proj-type').value = project?.type || 'binary';
  document.getElementById('proj-repo').value = project?.repo || '';
  document.getElementById('proj-versioncmd').value = project?.versionCmd || '';
  document.getElementById('proj-localpath').value = project?.localPath || '';
  document.getElementById('proj-image').value = project?.image || '';
  document.getElementById('proj-registry').value = project?.registry || 'dockerhub';
  document.getElementById('modal-error').textContent = '';
  updateModalFields();
  show('project-modal');
}

function updateModalFields() {
  const type = document.getElementById('proj-type').value;
  const showEl = (id, cond) => document.getElementById(id).classList.toggle('hidden', !cond);
  showEl('modal-versioncmd-group', ['binary', 'system'].includes(type));
  showEl('modal-localpath-group', ['git-release', 'git-commit'].includes(type));
  showEl('modal-image-group', type === 'docker');
  showEl('modal-registry-group', type === 'docker');
}

document.getElementById('proj-type').addEventListener('change', updateModalFields);
document.getElementById('modal-cancel-btn').addEventListener('click', () => hide('project-modal'));
document.getElementById('project-modal').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) hide('project-modal');
});

document.getElementById('modal-save-btn').addEventListener('click', async () => {
  const type = document.getElementById('proj-type').value;
  const proj = {
    id: document.getElementById('proj-id').value.trim(),
    name: document.getElementById('proj-name').value.trim(),
    type,
    repo: document.getElementById('proj-repo').value.trim(),
    enabled: true,
  };
  if (type === 'binary' || type === 'system') proj.versionCmd = document.getElementById('proj-versioncmd').value.trim();
  if (type === 'git-release' || type === 'git-commit') proj.localPath = document.getElementById('proj-localpath').value.trim();
  if (type === 'docker') {
    proj.image = document.getElementById('proj-image').value.trim();
    proj.registry = document.getElementById('proj-registry').value;
  }
  if (!proj.id || !proj.name || !proj.repo) {
    document.getElementById('modal-error').textContent = 'ID、名称、仓库为必填项';
    return;
  }
  const r = editingId
    ? await api('PUT', '/api/projects/' + encodeURIComponent(editingId), proj)
    : await api('POST', '/api/projects', proj);
  if (r && r.ok) {
    hide('project-modal');
    loadProjects();
  } else {
    document.getElementById('modal-error').textContent = r?.data?.error || '保存失败';
  }
});

window.editProject = async (id) => {
  const r = await api('GET', '/api/projects');
  if (!r) return;
  const p = r.data.find((x) => x.id === id);
  if (p) openModal(p);
};

window.deleteProject = async (id) => {
  if (!confirm('确认删除项目 ' + id + '？')) return;
  const r = await api('DELETE', '/api/projects/' + encodeURIComponent(id));
  if (r && r.ok) loadProjects();
  else alert(r?.data?.error || '删除失败');
};

// ── 设置页 ────────────────────────────────────────────────
function loadSettings() {
  loadAIConfig();
  loadNotifyConfig();
  loadScheduleConfig();
}

// AI
async function loadAIConfig() {
  const r = await api('GET', '/api/config/ai');
  if (!r || !r.ok) return;
  document.getElementById('ai-base-url').value = r.data.baseUrl || '';
  document.getElementById('ai-api-key').value = r.data.apiKey || '';
  if (r.data.model) {
    const sel = document.getElementById('ai-model-select');
    const exists = [...sel.options].find((o) => o.value === r.data.model);
    if (!exists) {
      const opt = document.createElement('option');
      opt.value = opt.textContent = r.data.model;
      sel.appendChild(opt);
    }
    sel.value = r.data.model;
  }
}

document.getElementById('fetch-models-btn').addEventListener('click', async () => {
  const btn = document.getElementById('fetch-models-btn');
  btn.disabled = true; btn.textContent = '拉取中...';
  const r = await api('POST', '/api/config/ai/models', {
    baseUrl: document.getElementById('ai-base-url').value,
    apiKey: document.getElementById('ai-api-key').value,
  });
  btn.disabled = false; btn.textContent = '拉取模型';
  if (!r || !r.ok) { alert(r?.data?.error || '拉取失败'); return; }
  const sel = document.getElementById('ai-model-select');
  const current = sel.value;
  sel.innerHTML = r.data.models.map((m) => `<option value="${m}">${m}</option>`).join('');
  if (current) sel.value = current;
});

document.getElementById('save-ai-btn').addEventListener('click', async () => {
  const r = await api('POST', '/api/config/ai', {
    baseUrl: document.getElementById('ai-base-url').value.trim(),
    apiKey: document.getElementById('ai-api-key').value.trim(),
    model: document.getElementById('ai-model-select').value,
  });
  setMsg('ai-save-msg', r?.ok ? '已保存' : (r?.data?.error || '保存失败'), !r?.ok);
});

// 通知
async function loadNotifyConfig() {
  const r = await api('GET', '/api/config/notify');
  if (!r || !r.ok) return;
  const d = r.data;
  document.getElementById('notify-provider').value = d.provider || 'off';
  document.getElementById('feishu-webhook').value = d.feishu?.webhook || '';
  document.getElementById('telegram-token').value = d.telegram?.botToken || '';
  document.getElementById('telegram-chatid').value = d.telegram?.chatId || '';
  document.getElementById('pushplus-token').value = d.pushplus?.token || '';
  document.getElementById('serverchan-key').value = d.serverchan?.sendKey || '';
  document.getElementById('qqbot-key').value = d.qqbot?.qmsgKey || '';
  updateNotifyFields();
}

function updateNotifyFields() {
  const p = document.getElementById('notify-provider').value;
  ['feishu', 'telegram', 'pushplus', 'serverchan', 'qqbot'].forEach((n) => {
    document.getElementById('notify-' + n).classList.toggle('hidden', p !== n);
  });
}

document.getElementById('notify-provider').addEventListener('change', updateNotifyFields);

document.getElementById('save-notify-btn').addEventListener('click', async () => {
  const r = await api('POST', '/api/config/notify', {
    provider: document.getElementById('notify-provider').value,
    feishu: { webhook: document.getElementById('feishu-webhook').value.trim() },
    telegram: { botToken: document.getElementById('telegram-token').value.trim(), chatId: document.getElementById('telegram-chatid').value.trim() },
    pushplus: { token: document.getElementById('pushplus-token').value.trim() },
    serverchan: { sendKey: document.getElementById('serverchan-key').value.trim() },
    qqbot: { qmsgKey: document.getElementById('qqbot-key').value.trim() },
  });
  setMsg('notify-save-msg', r?.ok ? '已保存' : (r?.data?.error || '保存失败'), !r?.ok);
});

document.getElementById('test-notify-btn').addEventListener('click', async () => {
  const btn = document.getElementById('test-notify-btn');
  btn.disabled = true;
  const r = await api('POST', '/api/config/notify/test');
  btn.disabled = false;
  if (r?.data?.skipped) setMsg('notify-save-msg', '通知已关闭，请先选择渠道', true);
  else setMsg('notify-save-msg', r?.ok ? '测试发送成功' : (r?.data?.error || '发送失败'), !r?.ok);
});

// 定时计划
function pickerToCron(interval, unit, hour, weekday) {
  if (unit === 'hour') return `0 */${interval} * * *`;
  if (unit === 'week') return `0 ${hour} * * ${weekday}`;
  // day
  if (parseInt(interval) === 1) return `0 ${hour} * * *`;
  return `0 ${hour} */${interval} * *`;
}

function cronToPicker(cronStr) {
  // 尝试解析常见格式
  const parts = (cronStr || '0 9 * * *').trim().split(/\s+/);
  if (parts.length !== 5) return { interval: '1', unit: 'day', hour: '9', weekday: '1' };
  const [min, h, dom, , dow] = parts;
  if (h.startsWith('*/')) {
    return { interval: h.slice(2), unit: 'hour', hour: '9', weekday: '1' };
  }
  if (dow !== '*') {
    return { interval: '1', unit: 'week', hour: h === '*' ? '9' : h, weekday: dow };
  }
  if (dom.startsWith('*/')) {
    return { interval: dom.slice(2), unit: 'day', hour: h === '*' ? '9' : h, weekday: '1' };
  }
  return { interval: '1', unit: 'day', hour: h === '*' ? '9' : h, weekday: '1' };
}

function updateSchedulePreview() {
  const interval = document.getElementById('schedule-interval').value;
  const unit = document.getElementById('schedule-unit').value;
  const hour = document.getElementById('schedule-hour').value;
  const weekday = document.getElementById('schedule-weekday').value;
  // 显示/隐藏相关字段
  const dayWrap = document.getElementById('schedule-day-wrap');
  const hourWrap = document.getElementById('schedule-hour-wrap');
  const atText = document.getElementById('schedule-at-text');
  dayWrap.classList.toggle('hidden', unit !== 'week');
  hourWrap.classList.toggle('hidden', unit === 'hour');
  if (unit !== 'hour') atText.textContent = unit === 'week' ? '的' : '每天';
  const cron = pickerToCron(interval, unit, hour, weekday);
  document.getElementById('schedule-cron-preview').textContent = cron;
}

['schedule-interval', 'schedule-unit', 'schedule-hour', 'schedule-weekday'].forEach((id) => {
  document.getElementById(id).addEventListener('change', updateSchedulePreview);
});

async function loadScheduleConfig() {
  const r = await api('GET', '/api/config/schedule');
  if (!r || !r.ok) return;
  const { cron, enabled, notifyOnClean } = r.data;
  const p = cronToPicker(cron || '0 9 * * *');
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  setVal('schedule-interval', p.interval);
  setVal('schedule-unit', p.unit);
  setVal('schedule-hour', p.hour);
  setVal('schedule-weekday', p.weekday);
  document.getElementById('schedule-enabled').checked = !!enabled;
  document.getElementById('schedule-notify-clean').checked = notifyOnClean !== false;
  updateSchedulePreview();
}

document.getElementById('save-schedule-btn').addEventListener('click', async () => {
  const interval = document.getElementById('schedule-interval').value;
  const unit = document.getElementById('schedule-unit').value;
  const hour = document.getElementById('schedule-hour').value;
  const weekday = document.getElementById('schedule-weekday').value;
  const cron = pickerToCron(interval, unit, hour, weekday);
  const r = await api('POST', '/api/config/schedule', {
    cron,
    enabled: document.getElementById('schedule-enabled').checked,
    notifyOnClean: document.getElementById('schedule-notify-clean').checked,
  });
  setMsg('schedule-save-msg', r?.ok ? '已保存' : (r?.data?.error || '保存失败'), !r?.ok);
});

// 修改密码
document.getElementById('settings-change-pw-btn').addEventListener('click', async () => {
  const pw = document.getElementById('settings-new-pw').value;
  const pw2 = document.getElementById('settings-confirm-pw').value;
  if (pw.length < 8) { setMsg('pw-save-msg', '密码至少 8 位', true); return; }
  if (pw !== pw2) { setMsg('pw-save-msg', '两次密码不一致', true); return; }
  const r = await api('POST', '/api/config/password', { password: pw });
  if (r && r.ok) {
    setMsg('pw-save-msg', '密码已修改，请重新登录', false);
    setTimeout(logout, 1500);
  } else {
    setMsg('pw-save-msg', r?.data?.error || '修改失败', true);
  }
});

// ── 初始化 ────────────────────────────────────────────────
if (token) {
  api('GET', '/api/patrol/status').then((r) => {
    if (r) enterMain();
    else showPage('login-page');
  });
} else {
  showPage('login-page');
}

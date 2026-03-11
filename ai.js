/**
 * AI 报告生成
 * - generateReport: 生成前端展示的完整 Markdown 报告
 * - generateNotifyText: 生成精简纯文本通知（控制在 15KB 以内）
 */

const https = require('https');

async function callAI(aiConfig, prompt, maxTokens = 2000) {
  const { baseUrl, apiKey, model } = aiConfig;
  if (!baseUrl || !apiKey || !model) throw new Error('AI 配置不完整（需要 baseUrl, apiKey, model）');

  const url = baseUrl.replace(/\/$/, '') + '/chat/completions';
  const parsed = new URL(url);
  const body = JSON.stringify({
    model,
    messages: [
      { role: 'system', content: '你是一个服务器项目版本巡检助手，负责分析巡检数据并生成报告。只输出报告内容本身，不要有任何自我介绍或无关内容。' },
      { role: 'user', content: prompt },
    ],
    temperature: 0.3,
    max_tokens: maxTokens,
  });

  return new Promise((resolve, reject) => {
    const opts = {
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'Content-Length': Buffer.byteLength(body),
      },
    };
    const req = https.request(opts, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.error) return reject(new Error(json.error.message || JSON.stringify(json.error)));
          const text = json.choices?.[0]?.message?.content;
          if (!text) return reject(new Error('AI 返回内容为空'));
          resolve(text);
        } catch (e) {
          reject(new Error('AI 响应解析失败: ' + data.slice(0, 200)));
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(60000, () => { req.destroy(new Error('AI 请求超时')); });
    req.write(body);
    req.end();
  });
}

// ── 构建完整报告 prompt（前端展示用，Markdown 格式）────────
function buildReportPrompt(results, checkTime) {
  const updated = results.filter((r) => r.updated);
  const failed = results.filter((r) => r.error);
  const latest = results.filter((r) => !r.updated && !r.error);

  let prompt = `请直接输出以下巡检报告，不要有任何自我介绍或无关内容。

你是服务器项目版本巡检助手。以下是 ${checkTime} 的巡检结果，请生成详细的中文巡检报告（Markdown 格式）。

`;

  if (updated.length > 0) {
    prompt += `## 有更新的项目（${updated.length} 个）\n\n`;
    for (const r of updated) {
      prompt += `### ${r.name}\n`;
      prompt += `- 本地版本：${r.localVersion}\n`;
      prompt += `- 最新版本：${r.remoteVersion}\n`;
      if (r.versionsSpanned && r.versionsSpanned.length > 1) {
        prompt += `- 跨越版本：${r.versionsSpanned.join(' → ')}\n`;
      }
      if (r.releaseUrl) prompt += `- Release：${r.releaseUrl}\n`;
      if (r.releaseNotes && r.releaseNotes.length > 10) {
        // 限制每个项目的 notes 长度避免 prompt 过大
        prompt += `- 更新说明（多版本合并）：\n${r.releaseNotes.slice(0, 3000)}\n`;
      }
      prompt += '\n';
    }
  }

  if (latest.length > 0) {
    prompt += `## 已是最新（${latest.length} 个）\n\n`;
    prompt += latest.map((r) => `- ${r.name}：${r.localVersion}`).join('\n');
    prompt += '\n\n';
  }

  if (failed.length > 0) {
    prompt += `## 检测失败（${failed.length} 个）\n\n`;
    prompt += failed.map((r) => `- ${r.name}：${r.error}`).join('\n');
    prompt += '\n\n';
  }

  prompt += `请输出格式要求：
1. 开头一句话总结整体情况
2. 有更新的项目逐一列出，包含：版本变化、跨越了哪些版本、关键更新摘要（按版本整理，突出重大变更）
3. 已是最新的项目简单列一行
4. 检测失败的项目提示需手动检查
5. 使用 Markdown 格式，语言简洁准确`;

  return prompt;
}

// ── 构建精简通知 prompt（纯文本，控制大小）───────────────
function buildNotifyPrompt(results, checkTime, fullReport) {
  const updated = results.filter((r) => r.updated);
  const failed = results.filter((r) => r.error);

  let prompt = `你是服务器项目版本巡检助手。以下是 ${checkTime} 的完整巡检报告，请将其精简为适合即时通讯推送的纯文本通知。\n\n`;
  prompt += `完整报告：\n${fullReport.slice(0, 3000)}\n\n`;
  prompt += `要求：
1. 纯文本，不使用任何 Markdown 符号（不用 #、*、**、-、>、\` 等）
2. 开头一句话总结（如：发现 X 个项目有更新）
3. 有更新的项目：重大更新详细说明（功能变化、破坏性变更、安全修复等），小更新/bugfix 合并为一句简短归纳
4. 已是最新的项目：仅一行列出项目名，不需要版本号
5. 检测失败的项目简单提及
6. 总字数控制在 800 字以内`;

  return prompt;
}

// ── 移除 Markdown 格式（备用）────────────────────────────
function stripMarkdown(text) {
  return text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^[>\-\*]\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\n{3}/g, '\n\n')
    .trim();
}

// ── 主函数：生成完整报告 + 精简通知 ─────────────────────
async function generateReport(results, aiConfig, checkTime) {
  const reportPrompt = buildReportPrompt(results, checkTime);
  let fullReport, notifyText;

  try {
    fullReport = await callAI(aiConfig, reportPrompt, 2000);
  } catch (e) {
    // AI 失败时生成基础报告
    const updated = results.filter((r) => r.updated);
    const failed = results.filter((r) => r.error);
    const latest = results.filter((r) => !r.updated && !r.error);
    fullReport = `## 巡检报告（${checkTime}）\n\n> AI 生成失败（${e.message}），以下为原始数据\n\n`;
    if (updated.length > 0) {
      fullReport += `### 有更新（${updated.length} 个）\n`;
      fullReport += updated.map((r) => {
        let s = `- **${r.name}**：${r.localVersion} → ${r.remoteVersion}`;
        if (r.versionsSpanned && r.versionsSpanned.length > 1) s += `（跨 ${r.versionsSpanned.length} 个版本）`;
        return s;
      }).join('\n');
      fullReport += '\n\n';
    } else {
      fullReport += '### 所有项目均为最新版本\n\n';
    }
    if (latest.length > 0) {
      fullReport += `### 已是最新（${latest.length} 个）\n`;
      fullReport += latest.map((r) => `- ${r.name}：${r.localVersion}`).join('\n') + '\n\n';
    }
    if (failed.length > 0) {
      fullReport += `### 检测失败（${failed.length} 个）\n`;
      fullReport += failed.map((r) => `- ${r.name}：${r.error}`).join('\n');
    }
    notifyText = stripMarkdown(fullReport).slice(0, 1000);
    return { success: false, report: fullReport, notifyText, error: e.message };
  }

  // 生成精简通知文本
  try {
    notifyText = await callAI(aiConfig, buildNotifyPrompt(results, checkTime, fullReport), 800);
    // 确保不超过 15KB
    if (Buffer.byteLength(notifyText, 'utf8') > 15000) {
      notifyText = notifyText.slice(0, 5000) + '\n（内容过长已截断）';
    }
  } catch (e) {
    // 降级：直接清除 Markdown
    notifyText = stripMarkdown(fullReport).slice(0, 1000);
  }

  return { success: true, report: fullReport, notifyText, prompt: reportPrompt };
}

async function fetchModels(baseUrl, apiKey) {
  const url = baseUrl.replace(/\/$/, '') + '/models';
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method: 'GET',
      headers: { 'Authorization': `Bearer ${apiKey}` },
    };
    const req = https.request(opts, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          const models = (json.data || []).map((m) => m.id).filter(Boolean);
          resolve(models);
        } catch (e) {
          reject(new Error('模型列表解析失败'));
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(new Error('timeout')); });
    req.end();
  });
}

module.exports = { generateReport, fetchModels };

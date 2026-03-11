/**
 * 版本检测引擎
 * 支持 5 种类型：binary, docker, git-release, git-commit, system
 */

const { execSync } = require('child_process');
const https = require('https');

// ── HTTP 工具 ──────────────────────────────────────────────
function httpGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const opts = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      headers: {
        'User-Agent': 'repo-patrol/1.0',
        ...headers,
      },
    };
    const req = https.get(opts, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return httpGet(res.headers.location, headers).then(resolve).catch(reject);
      }
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(new Error('timeout')); });
  });
}

// ── GitHub API ─────────────────────────────────────────────
async function githubLatestRelease(repo) {
  const res = await httpGet(`https://api.github.com/repos/${repo}/releases/latest`);
  if (res.status !== 200) throw new Error(`GitHub API ${res.status}: ${res.body.slice(0, 200)}`);
  const data = JSON.parse(res.body);
  return {
    tag: data.tag_name,
    name: data.name,
    body: data.body || '',
    publishedAt: data.published_at,
    url: data.html_url,
  };
}

// 获取从 localTag 之后到最新的所有 releases（最多取前20个），合并 notes
async function githubReleasesSince(repo, localTag) {
  const res = await httpGet(`https://api.github.com/repos/${repo}/releases?per_page=20`);
  if (res.status !== 200) throw new Error(`GitHub API ${res.status}: ${res.body.slice(0, 200)}`);
  const all = JSON.parse(res.body);
  if (!all.length) throw new Error('无 releases');
  const latest = all[0];
  // 找出比本地版本新的 releases
  const normalLocal = (localTag || '').replace(/^v/, '').toLowerCase();
  const newer = all.filter((r) => r.tag_name.replace(/^v/, '').toLowerCase() !== normalLocal);
  // 如果找不到本地版本则取最近3个
  const localIdx = all.findIndex((r) => r.tag_name.replace(/^v/, '').toLowerCase() === normalLocal);
  const toInclude = localIdx === -1 ? all.slice(0, 3) : all.slice(0, localIdx);
  const combinedNotes = toInclude
    .map((r) => `### ${r.tag_name}\n${r.body || '（无更新说明）'}`)
    .join('\n\n');
  return {
    tag: latest.tag_name,
    name: latest.name,
    body: combinedNotes,
    publishedAt: latest.published_at,
    url: latest.html_url,
    versionsSpanned: toInclude.map((r) => r.tag_name),
  };
}

async function githubLatestCommit(repo, branch = 'main') {
  // 先尝试 main，再尝试 master
  for (const b of [branch, 'main', 'master']) {
    try {
      const res = await httpGet(`https://api.github.com/repos/${repo}/commits/${b}`);
      if (res.status === 200) {
        const data = JSON.parse(res.body);
        return { sha: data.sha.slice(0, 7), fullSha: data.sha, branch: b };
      }
    } catch {}
  }
  throw new Error(`无法获取 ${repo} 的最新 commit`);
}

// ── 本地版本检测 ───────────────────────────────────────────
function getLocalVersion(project) {
  try {
    if (project.type === 'docker') {
      // docker inspect 获取 digest
      const out = execSync(
        `docker image inspect "${project.image}" --format '{{index .RepoDigests 0}}' 2>/dev/null`,
        { encoding: 'utf8', timeout: 10000 }
      ).trim();
      if (!out) return { version: null, raw: '' };
      const digest = out.includes('@') ? out.split('@')[1] : out;
      return { version: digest, raw: out };
    }
    if (project.versionCmd) {
      const out = execSync(project.versionCmd, { encoding: 'utf8', timeout: 15000 }).trim();
      // 提取版本号（vX.Y.Z 或 X.Y.Z）
      const m = out.match(/v?(\d+\.\d+[.\d]*)/);
      return { version: m ? (out.includes('v') ? (out.startsWith('v') ? out.split('\n')[0].trim() : 'v' + m[1]) : m[0]) : out.split('\n')[0].trim(), raw: out };
    }
    if (project.type === 'git-commit') {
      const out = execSync(`cd "${project.localPath}" && git rev-parse HEAD`, { encoding: 'utf8', timeout: 10000 }).trim();
      return { version: out.slice(0, 7), fullSha: out };
    }
    if (project.type === 'git-release') {
      const out = execSync(`cd "${project.localPath}" && git describe --tags --abbrev=0 2>/dev/null || git rev-parse --short HEAD`, { encoding: 'utf8', timeout: 10000 }).trim();
      return { version: out };
    }
    return { version: 'unknown', raw: '' };
  } catch (e) {
    return { version: null, error: e.message };
  }
}

// ── 远端版本检测 ───────────────────────────────────────────
async function getRemoteVersion(project) {
  if (project.type === 'docker') {
    return getRemoteDockerDigest(project);
  }
  if (project.type === 'git-commit') {
    const info = await githubLatestCommit(project.repo, project.branch);
    return { version: info.sha, fullSha: info.fullSha, releaseNotes: '' };
  }
  // binary, git-release, system → GitHub Releases（合并多版本）
  const rel = await githubReleasesSince(project.repo, project._localVersion);
  return {
    version: rel.tag,
    releaseNotes: rel.body,
    publishedAt: rel.publishedAt,
    releaseUrl: rel.url,
    releaseName: rel.name,
    versionsSpanned: rel.versionsSpanned,
  };
}

async function getRemoteDockerDigest(project) {
  const image = project.image; // e.g. ghcr.io/chenyme/grok2api:latest
  const registry = project.registry || 'dockerhub';

  if (registry === 'ghcr.io' || image.startsWith('ghcr.io/')) {
    // GHCR: public image, no auth needed for anonymous
    const parts = image.replace('ghcr.io/', '').split(':');
    const name = parts[0];
    const tag = parts[1] || 'latest';
    const res = await httpGet(
      `https://ghcr.io/v2/${name}/manifests/${tag}`,
      { Accept: 'application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.v2+json' }
    );
    const digest = res.headers['docker-content-digest'];
    if (digest) return { version: digest, releaseNotes: '（Docker 镜像，无 Release Notes）' };
    throw new Error(`GHCR 未返回 digest，status=${res.status}`);
  }

  // Docker Hub
  const parts = image.split(':');
  const nameTag = parts[0]; // e.g. vaultwarden/server
  const tag = parts[1] || 'latest';
  // Get token
  const tokenRes = await httpGet(`https://auth.docker.io/token?service=registry.docker.io&scope=repository:${nameTag}:pull`);
  const token = JSON.parse(tokenRes.body).token;
  const manifestRes = await httpGet(
    `https://registry-1.docker.io/v2/${nameTag}/manifests/${tag}`,
    {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.docker.distribution.manifest.v2+json,application/vnd.oci.image.index.v1+json',
    }
  );
  const digest = manifestRes.headers['docker-content-digest'];
  if (digest) return { version: digest, releaseNotes: '（Docker 镜像，无 Release Notes）' };
  throw new Error(`Docker Hub 未返回 digest，status=${manifestRes.status}`);
}

// ── 版本对比 ───────────────────────────────────────────────
function normalizeTag(v) {
  if (!v) return '';
  return v.trim().replace(/^v/, '').toLowerCase();
}

function hasUpdate(localVersion, remoteVersion, type) {
  if (!localVersion || !remoteVersion) return false;
  if (type === 'docker') {
    // digest 直接对比
    const l = localVersion.replace(/.*sha256:/, 'sha256:');
    const r = remoteVersion.replace(/.*sha256:/, 'sha256:');
    return l !== r;
  }
  if (type === 'git-commit') {
    return localVersion.slice(0, 7) !== remoteVersion.slice(0, 7);
  }
  // 版本号对比
  return normalizeTag(localVersion) !== normalizeTag(remoteVersion);
}

// ── 主入口：检查单个项目 ───────────────────────────────────
async function checkProject(project) {
  const result = {
    id: project.id,
    name: project.name,
    type: project.type,
    repo: project.repo,
    localVersion: null,
    remoteVersion: null,
    updated: false,
    releaseNotes: '',
    releaseUrl: '',
    publishedAt: '',
    error: null,
  };

  try {
    const local = getLocalVersion(project);
    if (local.error) throw new Error(`本地版本检测失败: ${local.error}`);
    result.localVersion = local.version;

    // 传入本地版本供多版本对比使用
    project._localVersion = local.version;

    const remote = await getRemoteVersion(project);
    result.remoteVersion = remote.version;
    result.releaseNotes = remote.releaseNotes || '';
    result.releaseUrl = remote.releaseUrl || '';
    result.publishedAt = remote.publishedAt || '';
    result.releaseName = remote.releaseName || '';

    result.updated = hasUpdate(result.localVersion, result.remoteVersion, project.type);
  } catch (e) {
    result.error = e.message;
  }

  return result;
}

// ── 批量检查（并发限制 3）──────────────────────────────────
async function checkAll(projects) {
  const enabled = projects.filter((p) => p.enabled !== false);
  const results = [];
  // 分批并发
  for (let i = 0; i < enabled.length; i += 3) {
    const batch = enabled.slice(i, i + 3);
    const batchResults = await Promise.all(batch.map(checkProject));
    results.push(...batchResults);
  }
  return results;
}

module.exports = { checkAll, checkProject };

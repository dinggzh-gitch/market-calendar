import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_PATH = path.join(ROOT, 'data', 'shared_notes.json');
const REPO = process.env.GITHUB_REPOSITORY || 'dinggzh-gitch/market-calendar';
const TOKEN = process.env.GITHUB_TOKEN || '';

function getBeijingIso(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  }).formatToParts(date);
  const m = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const hh = m.hour === '24' ? '00' : m.hour;
  return `${m.year}-${m.month}-${m.day}T${hh}:${m.minute}:${m.second}+08:00`;
}

function parseIssueToNote(issue) {
  // Title convention: "[eventId] 昵称 | 观点标签" or "[eventId] 标题"
  const title = (issue.title || '').trim();
  const idMatch = title.match(/^\[([a-z0-9-]+)\]\s*(.*)$/i);
  const eventId = idMatch ? idMatch[1] : 'general';
  const rest = idMatch ? idMatch[2] : title;

  const body = (issue.body || '').trim();
  const authorMatch = body.match(/^昵称[：:]\s*(.+)$/m);
  const stanceMatch = body.match(/^观点[：:]\s*(.+)$/m);
  const cleanBody = body
    .replace(/^昵称[：:].*$/gm, '')
    .replace(/^观点[：:].*$/gm, '')
    .replace(/^关联事件[：:].*$/gm, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  return {
    id: `gh-${issue.number}`,
    issueNumber: issue.number,
    url: issue.html_url,
    eventId,
    author: authorMatch ? authorMatch[1].trim() : (issue.user?.login || '匿名朋友'),
    githubUser: issue.user?.login || '',
    stance: stanceMatch ? stanceMatch[1].trim() : '观察思考',
    title: rest || '共享思考',
    content: cleanBody || rest,
    createdAt: getBeijingIso(new Date(issue.created_at)),
    updatedAt: getBeijingIso(new Date(issue.updated_at)),
    commentsCount: issue.comments || 0
  };
}

async function main() {
  const headers = {
    'User-Agent': 'MarketCalendarSync/1.0',
    'Accept': 'application/vnd.github+json'
  };
  if (TOKEN) headers['Authorization'] = `Bearer ${TOKEN}`;

  let prev = { schemaVersion: 1, updatedAt: getBeijingIso(), repo: REPO, notes: [] };
  if (fs.existsSync(OUT_PATH)) {
    try { prev = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8')); } catch {}
  }

  try {
    const url = `https://api.github.com/repos/${REPO}/issues?labels=shared-note&state=open&per_page=100&sort=updated&direction=desc`;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(9000) });
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    const issues = await res.json();
    const notes = issues
      .filter(i => !i.pull_request)
      .map(parseIssueToNote);

    const out = {
      schemaVersion: 1,
      updatedAt: getBeijingIso(),
      repo: REPO,
      notesCount: notes.length,
      notes
    };
    fs.writeFileSync(OUT_PATH, JSON.stringify(out, null, 2) + '\n', 'utf8');
    console.log(`💬 共享笔记同步完成：共 ${notes.length} 条公开思考`);
  } catch (err) {
    if (!fs.existsSync(OUT_PATH)) {
      fs.writeFileSync(OUT_PATH, JSON.stringify(prev, null, 2) + '\n', 'utf8');
    }
    console.log(`ℹ️ 跳过远程共享笔记同步（${err.message}），已保留本地 data/shared_notes.json`);
  }
}

main();

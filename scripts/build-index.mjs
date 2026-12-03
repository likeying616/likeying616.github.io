#!/usr/bin/env node
/**
 * 生成 _index.json：首页和主题页需要的全部列表信息。
 *
 * 以前这些信息是访客打开页面时，由浏览器调 GitHub 接口（列目录）+ 逐篇下载文章开头
 * 拼出来的，未登录时每个 IP 每小时只有 60 次额度。现在改成在构建时算一次：
 * 推送到 main 后由 .github/workflows/deploy.yml 运行本脚本，把清单一起发布。
 *
 * 不依赖任何 npm 包，只用 Node 内置模块；本地也可以直接跑：
 *
 *   node scripts/build-index.mjs
 *
 * 规则与 assets/app.js 保持一致：根目录下每个文件夹是一个主题，主题文件夹里直接
 * 放置的 .html 是文章，以 . 或 _ 开头的文件和文件夹不列出。
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '_index.json');

const ROOT_SKIP = new Set(['assets', 'scripts', 'node_modules']); // 根目录下不作为主题的文件夹
const ARTICLE_RE = /\.html?$/i;
const COVER_RE = /^cover\.(jpe?g|png|webp|gif|avif|svg)$/i;
const TOPIC_META_FILE = '_topic.json';
const HEAD_LIMIT = 256 * 1024; // 只读文章开头这么多字节，和浏览器端一致
const MAX_TAGS = 5;

// ---------- 主流程 ----------

async function build() {
  const topics = [];

  for (const entry of await fs.readdir(ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || isHidden(entry.name) || ROOT_SKIP.has(entry.name)) continue;
    topics.push(await readTopic(entry.name));
  }

  topics.sort((a, b) => byName(a.name, b.name));

  const data = {
    generator: 'scripts/build-index.mjs',
    generated: new Date().toISOString(),
    topics,
  };

  await fs.writeFile(OUT, `${JSON.stringify(data, null, 2)}\n`, 'utf8');

  const articles = topics.reduce((sum, topic) => sum + topic.articles.length, 0);
  console.log(`_index.json 已生成：${topics.length} 个主题 / ${articles} 篇文章`);
}

// 同一目录里同时放了好几张 cover 时，按这个顺序取第一张（jpg 体积最小，优先）
const COVER_PREFERENCE = ['jpg', 'jpeg', 'webp', 'avif', 'png', 'gif', 'svg'];

function pickCover(files) {
  const candidates = files.filter((file) => COVER_RE.test(file));
  if (!candidates.length) return '';
  const rank = (file) => {
    const index = COVER_PREFERENCE.indexOf(file.split('.').pop().toLowerCase());
    return index === -1 ? COVER_PREFERENCE.length : index;
  };
  return candidates.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))[0];
}

async function readTopic(name) {
  const dir = path.join(ROOT, name);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);

  const topic = {
    name,
    path: name,
    title: name,
    description: '',
    order: null,
    // 主题目录下直接放一张 cover.*，就作为这个主题在首页卡片上的封面
    cover: '',
    articles: [],
  };

  if (files.includes(TOPIC_META_FILE)) {
    try {
      const meta = JSON.parse(await fs.readFile(path.join(dir, TOPIC_META_FILE), 'utf8'));
      if (typeof meta.title === 'string' && meta.title.trim()) topic.title = meta.title.trim();
      if (typeof meta.description === 'string') topic.description = meta.description.trim();
      if (meta.order !== null && meta.order !== undefined && Number.isFinite(+meta.order)) topic.order = +meta.order;
    } catch (err) {
      console.warn(`跳过 ${name}/${TOPIC_META_FILE}：${err.message}`);
    }
  }

  const topicCover = pickCover(files);
  if (topicCover) topic.cover = `${name}/${topicCover}`;

  // 与文章同名的文件夹里放一张 cover.*，就作为这篇文章在列表里的封面
  const covers = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory() || isHidden(entry.name)) continue;
    const inner = await fs.readdir(path.join(dir, entry.name)).catch(() => []);
    const cover = pickCover(inner);
    if (cover) covers.set(entry.name, `${name}/${entry.name}/${cover}`);
  }

  for (const file of files.filter((name) => ARTICLE_RE.test(name) && !isHidden(name)).sort(byName)) {
    const articlePath = `${name}/${file}`;
    const info = await readArticle(path.join(dir, file), articlePath);
    topic.articles.push({
      path: articlePath,
      name: file,
      title: info.title || stem(file),
      description: info.description,
      date: info.date,
      tags: info.tags,
      // 站点相对路径或 http(s) 绝对地址；空字符串表示没有封面
      cover: resolveCover(info.coverMeta, articlePath, covers.get(stem(file)) || ''),
    });
  }

  return topic;
}

// ---------- 读一篇文章的 <head> ----------

async function readArticle(file, articlePath) {
  let html;
  try {
    html = await readHead(file, HEAD_LIMIT);
  } catch (err) {
    console.warn(`读不到 ${articlePath}：${err.message}`);
    return { title: '', description: '', date: '', tags: [], coverMeta: '' };
  }
  return parseDocument(html);
}

async function readHead(file, limit) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, limit);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

// 标题、摘要、日期、标签、封面都从 HTML 的 <head> 里取，不看文件名
function parseDocument(html) {
  const headEnd = html.search(/<\/head\s*>/i);
  const head = headEnd >= 0 ? html.slice(0, headEnd) : html;
  const body = headEnd >= 0 ? html.slice(headEnd) : '';

  const title =
    clean(firstMatch(head, /<title[^>]*>([\s\S]*?)<\/title>/i)) ||
    clean(firstMatch(body, /<h1[^>]*>([\s\S]*?)<\/h1>/i)) ||
    clean(firstMatch(head, /<h1[^>]*>([\s\S]*?)<\/h1>/i));

  const metas = readMetas(head);
  const rawDate =
    metas.date ||
    metas['article:published_time'] ||
    firstMatch(body, /<time[^>]*\bdatetime\s*=\s*["']([^"']+)["']/i) ||
    '';

  return {
    title,
    description: clean(metas.description || metas['og:description'] || firstParagraph(body)),
    date: (/^\d{4}-\d{2}-\d{2}/.exec(rawDate) || [''])[0],
    tags: splitTags(metas.keywords || ''),
    coverMeta: metas.cover || '',
  };
}

function readMetas(scope) {
  const out = {};
  const tagRe = /<meta\b[^>]*>/gi;
  let match;
  while ((match = tagRe.exec(scope))) {
    const attrs = readAttrs(match[0]);
    const key = String(attrs.name || attrs.property || '').toLowerCase();
    if (!key || attrs.content === undefined || key in out) continue;
    out[key] = attrs.content;
  }
  return out;
}

function readAttrs(tag) {
  const out = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let match;
  while ((match = attrRe.exec(tag))) out[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  return out;
}

function firstParagraph(body) {
  const paragraphRe = /<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi;
  let match;
  while ((match = paragraphRe.exec(body))) {
    const text = clean(match[1]);
    if (text) return text.slice(0, 120);
  }
  return '';
}

function firstMatch(text, re) {
  const match = re.exec(text);
  return match ? match[1] : '';
}

// ---------- 小工具 ----------

const isHidden = (name) => /^[._]/.test(name);
const stem = (file) => file.replace(/\.html?$/i, '');

// 与 assets/app.js 相同：英文名在前，中文名按拼音在后
function byName(a, b) {
  return Number(!/^[a-z0-9]/i.test(a)) - Number(!/^[a-z0-9]/i.test(b)) || a.localeCompare(b, 'zh');
}

const stripTags = (value) => String(value || '').replace(/<[^>]*>/g, ' ');
const clean = (value) => decodeEntities(stripTags(value)).replace(/\s+/g, ' ').trim();

function splitTags(value) {
  const tags = String(value)
    .split(/[,，;；、\s]+/)
    .map((tag) => clean(tag))
    .filter(Boolean);
  return [...new Set(tags)].slice(0, MAX_TAGS);
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(value) {
  return String(value || '').replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === '#') {
      const num = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(num) && num > 0 && num <= 0x10ffff ? String.fromCodePoint(num) : whole;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? whole;
  });
}

// 封面：meta 里可能是相对路径（相对文章所在目录），也可能是完整地址
function resolveCover(raw, articlePath, fallback) {
  const value = String(raw || '').trim();
  if (!value) return fallback;
  if (/^https?:\/\//i.test(value)) return value;
  try {
    const url = new URL(value, `https://site.invalid/${articlePath}`);
    if (url.origin !== 'https://site.invalid') return url.href;
    return decodePath(url.pathname.replace(/^\//, ''));
  } catch {
    return fallback;
  }
}

function decodePath(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

build().catch((err) => {
  console.error(`生成 _index.json 失败：${err.message}`);
  process.exitCode = 1;
});

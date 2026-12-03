/*
 * 目录站逻辑 —— 纯静态、无依赖。
 *
 * 列表信息优先读构建时生成的 _index.json（scripts/build-index.mjs，由 GitHub Actions 在
 * 每次推送后生成）：一个静态文件，不占用任何接口额度。
 *
 * 仓库还没配置 Actions 时，退回老办法：通过 GitHub API 读取仓库文件树（未登录时每个 IP
 * 每小时 60 次，结果缓存在浏览器里，接口失败时沿用旧数据），再逐篇下载文章开头，从 HTML
 * 的 <head> 中读取标题、摘要等信息。
 */
(function () {
  'use strict';

  // ---------- 配置与常量 ----------
  const SITE = Object.assign({ owner: '', repo: '', branch: 'HEAD' }, window.SITE);
  const IGNORE = new Set(['assets', 'scripts']); // 根目录下不作为主题的文件夹
  const MANIFEST = '_index.json'; // 构建时生成的清单，见 scripts/build-index.mjs
  const CONCURRENCY = 8; // 同时读取的文章数
  const CHUNK = 64 * 1024; // 读文章先取开头 64KB，绝大多数文章的 <head> 都在这里
  const HEAD_LIMIT = 256 * 1024; // <head> 特别大时，最多读到这么多
  const TIMEOUT = 15 * 1000; // 单个请求的超时时间
  const RETRY = [4, 8]; // 文章读不到时的重试间隔（秒）：刚推送的文件要等 Pages 部署几十秒

  const ARTICLE_RE = /\.html?$/i;
  const COVER_RE = /^cover\.(jpe?g|png|webp|gif|avif|svg)$/i;
  const TOPIC_META_FILE = '_topic.json';

  const MESSAGES = {
    file: ['请通过网页服务器访问', '浏览器不允许网页读取本地文件（file://）。部署到 GitHub Pages 后即可正常访问；本地预览请用静态服务器打开，例如在项目目录运行 <code>python -m http.server 8000</code>。'],
    local: ['本地预览需要先填写仓库', '文件清单要从 GitHub 读取。请先在 <code>index.html</code> 开头的 <code>window.SITE</code> 里填写 <code>owner</code> 和 <code>repo</code>，并确保仓库已推送到 GitHub。'],
    noconfig: ['还没有配置仓库', '部署在 GitHub Pages（地址形如 <code>用户名.github.io</code>）时会自动识别仓库。使用自定义域名时，请在 <code>index.html</code> 开头的 <code>window.SITE</code> 里填写 <code>owner</code> 和 <code>repo</code>。'],
    notfound: ['找不到仓库', '请确认仓库是 Public（私有仓库无法匿名读取），并且 <code>owner</code>、<code>repo</code> 填写正确。'],
    limited: ['GitHub 接口调用次数已达上限', '未登录时，每个 IP 每小时可以查询 60 次。'],
    network: ['连接 GitHub 失败', '请检查网络后重试。'],
    server: ['GitHub 接口暂时不可用', '请稍后重试。'],
  };

  const ICON = {
    arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>',
    external: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',
  };

  // ---------- 运行环境 ----------
  const app = document.getElementById('app');
  const BASE = location.pathname.replace(/[^/]*$/, ''); // 站点所在目录，形如 "/repo/" 或 "/"
  const ROOT = new URL(BASE, location.href).href;
  const SITE_TITLE = document.title.trim() || '目录';
  const SITE_TAGLINE = (document.querySelector('meta[name="description"]')?.content || '').trim() || SITE_TITLE;
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const repo = detectRepo();

  const state = { tree: null, stale: false, reset: 0, gen: 0, route: undefined };
  let metaCache = read('meta') || {};
  let saveTimer = 0;

  // ---------- 通用工具 ----------
  const esc = (value) => String(value).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const siteUrl = (path) => ROOT + path.split('/').map(encodeURIComponent).join('/');
  // 封面既可以是仓库里的相对路径，也可以直接写外链
  const absUrl = (raw) => {
    const value = String(raw || '').trim();
    if (!value) return '';
    return /^https?:\/\//i.test(value) ? value : siteUrl(value);
  };
  const topicUrl = (name) => '#/' + encodeURIComponent(name);
  const isHidden = (name) => /^[._]/.test(name);
  const stem = (path) => path.replace(/\.html?$/i, '');
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const fail = (kind, reset) => Object.assign(new Error(kind), { kind, reset });
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');

  // 排序习惯：英文名在前，中文名按拼音在后
  function byName(a, b) {
    return Number(!/^[a-z0-9]/i.test(a)) - Number(!/^[a-z0-9]/i.test(b)) || a.localeCompare(b, 'zh');
  }

  // 部署在 *.github.io 时自动识别仓库；用户站点（仓库名为“用户名.github.io”）发布在根路径
  function detectRepo() {
    if (SITE.owner && SITE.repo) return { owner: SITE.owner, repo: SITE.repo };
    const match = /^([^.]+)\.github\.io$/i.exec(location.hostname);
    if (!match) return null;
    return { owner: match[1], repo: BASE.split('/')[1] || `${match[1]}.github.io` };
  }

  // 缓存按仓库区分，换仓库后不会读到旧数据
  function storageKey(name) {
    return `directory-site:${name}:${repo ? `${repo.owner}/${repo.repo}` : ''}`;
  }

  function read(name) {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey(name)));
      return value && typeof value === 'object' ? value : null;
    } catch {
      return null; // 隐私模式或禁用了本地存储：只是没有缓存，不影响使用
    }
  }

  function write(name, value) {
    try {
      localStorage.setItem(storageKey(name), JSON.stringify(value));
    } catch {
      // 存储空间不足或被禁用时忽略
    }
  }

  // ---------- 网络读取 ----------
  function request(url, headers) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT);
    // no-store：每次都问服务器，避免拿到部署前的旧内容
    return fetch(url, { cache: 'no-store', headers, signal: controller.signal }).finally(() => clearTimeout(timer));
  }

  const httpError = (status) => Object.assign(new Error('HTTP ' + status), { status });

  async function fetchText(url) {
    const res = await request(url);
    if (!res.ok) throw httpError(res.status);
    return res.text();
  }

  // 只读文章的开头部分，带大图的长文不会被整篇下载。
  // GitHub Pages 支持 Range 请求，可以精确地只取前若干字节；不支持的服务器会忽略 Range 并返回 200，这时读到上限就断开。
  async function fetchHead(url) {
    const first = await readRange(url, 0, CHUNK);
    let bytes = first.bytes;
    if (first.partial && !enough(toText(bytes))) bytes = join([bytes, (await readRange(url, CHUNK, HEAD_LIMIT)).bytes]);
    return parse(toText(bytes));
  }

  // 标题读到了，而且摘要也有着落（有 description，或者正文第一段已完整读到），就不用再读
  function enough(text) {
    const doc = parse(text);
    if (!doc.querySelector('title')) return false;
    return Boolean(doc.querySelector('meta[name="description" i]')) || /<p[\s>][\s\S]*?<\/p\s*>/i.test(text);
  }

  // 返回 { bytes, partial }，partial 表示文件在 end 之后还有内容
  async function readRange(url, start, end) {
    const res = await request(url, { Range: `bytes=${start}-${end - 1}` });
    if (res.status !== 200 && res.status !== 206) throw httpError(res.status);
    const ranged = res.status === 206;
    const bytes = await readBytes(res, ranged ? end - start : HEAD_LIMIT - start);
    const total = Number((/\/(\d+)$/.exec(res.headers.get('content-range') || '') || [])[1]);
    return { bytes, partial: ranged && total > end };
  }

  // 按需读取，累计到 limit 字节就断开连接
  async function readBytes(res, limit) {
    if (!res.body) return new Uint8Array(await res.arrayBuffer());

    const reader = res.body.getReader();
    const parts = [];
    let size = 0;
    try {
      while (size < limit) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        size += value.byteLength;
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    return join(parts);
  }

  // 分段读到的内容先按字节拼起来、最后统一解码，跨在分段边界上的汉字不会变成乱码
  function join(parts) {
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
    parts.reduce((offset, part) => (out.set(part, offset), offset + part.byteLength), 0);
    return out;
  }

  const toText = (bytes) => new TextDecoder().decode(bytes);

  // ---------- 文件树 ----------
  async function fetchTree() {
    const tree = await githubTree();
    const changed = !state.tree || JSON.stringify(tree.topics) !== JSON.stringify(state.tree.topics);
    state.tree = tree;
    state.stale = false;
    state.reset = 0;
    write('tree', tree);
    pruneMeta(tree);
    return changed;
  }

  async function githubTree() {
    const api = `https://api.github.com/repos/${repo.owner}/${repo.repo}/git/trees/${encodeURIComponent(SITE.branch)}?recursive=1`;
    let res;
    try {
      res = await request(api, { Accept: 'application/vnd.github+json' });
    } catch {
      throw fail('network'); // 断网或超时
    }
    if (!res.ok) {
      if (res.status === 404) throw fail('notfound');
      const limited = (res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0';
      throw fail(limited ? 'limited' : 'server', Number(res.headers.get('x-ratelimit-reset')) * 1000);
    }
    const data = await res.json();
    return {
      at: Date.now(),
      topics: indexTree(Array.isArray(data.tree) ? data.tree : []),
      truncated: Boolean(data.truncated),
    };
  }

  // 把仓库文件列表整理成“主题 → 文章”的结构
  function indexTree(entries) {
    const topics = new Map();
    const covers = new Map();
    const topic = (name) => {
      if (!topics.has(name)) topics.set(name, { name, path: name, metaPath: '', metaSha: '', cover: '', articles: [] });
      return topics.get(name);
    };

    for (const entry of entries) {
      const [top, file, asset] = entry.path.split('/');
      if (isHidden(top) || IGNORE.has(top)) continue;
      if (entry.type === 'tree') {
        topic(top); // 文件夹就是主题，哪怕里面还没有文章
        continue;
      }
      if (entry.type !== 'blob' || entry.mode === '120000' || !file) continue; // 符号链接也跳过
      if (asset) {
        if (COVER_RE.test(asset) && !isHidden(file)) covers.set(`${top}/${file}`, entry.path); // “文章同名文件夹/cover.jpg” 作为封面
        continue;
      }
      if (file === TOPIC_META_FILE) {
        Object.assign(topic(top), { metaPath: entry.path, metaSha: entry.sha });
        continue;
      }
      // 主题目录下直接放一张 cover.*，就是主题自己的封面
      if (COVER_RE.test(file) && !isHidden(file)) {
        topic(top).cover = entry.path;
        continue;
      }
      // 只认主题文件夹下直接放置的 HTML；以 . 或 _ 开头的文件不列出
      if (ARTICLE_RE.test(file) && !isHidden(file)) topic(top).articles.push({ path: entry.path, name: file, sha: entry.sha, cover: '' });
    }

    for (const item of topics.values()) {
      item.articles.sort((a, b) => byName(a.path, b.path));
      for (const article of item.articles) article.cover = covers.get(stem(article.path)) || '';
    }
    return [...topics.values()].sort((a, b) => byName(a.name, b.name));
  }

  // ---------- 构建期清单 ----------
  // _index.json 里的标题、摘要、日期、标签、封面都是构建时算好的，这里整理成
  // 和接口模式一致的结构，后面的渲染逻辑不需要区分来源。
  async function fetchManifest() {
    const res = await request(ROOT + MANIFEST);
    if (!res.ok) throw httpError(res.status);
    const data = await res.json();
    if (!data || !Array.isArray(data.topics)) throw new Error('清单格式不对');
    return { at: Date.now(), topics: data.topics.map(normalizeTopic), truncated: false };
  }

  function normalizeTopic(raw) {
    const name = String(raw.name || '');
    const articles = Array.isArray(raw.articles) ? raw.articles : [];
    return {
      name,
      path: String(raw.path || name),
      metaPath: '',
      metaSha: '',
      info: {
        title: String(raw.title || name).trim() || name,
        description: String(raw.description || '').trim(),
        order: raw.order === null || raw.order === undefined || !Number.isFinite(+raw.order) ? Infinity : +raw.order,
        cover: absUrl(raw.cover),
      },
      articles: articles.map((item) => {
        const cover = String(item.cover || '');
        return {
          path: String(item.path || ''),
          name: String(item.name || ''),
          sha: '',
          cover,
          info: {
            title: String(item.title || item.name || '').trim(),
            description: String(item.description || '').trim(),
            date: String(item.date || '').trim(),
            tags: Array.isArray(item.tags) ? item.tags.map(String).slice(0, 5) : [],
            cover: absUrl(cover),
          },
        };
      }),
    };
  }

  // 文件内容变化时 sha 会变，所以按“路径 + sha”缓存读到的信息，没变的文件不再下载
  async function cached(path, sha, loader) {
    const hit = metaCache[path];
    if (sha && hit && hit.sha === sha) return hit.data;
    const data = await loader();
    if (sha) {
      metaCache[path] = { sha, data };
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flushMeta, 300);
    }
    return data;
  }

  function flushMeta() {
    clearTimeout(saveTimer);
    write('meta', metaCache);
  }

  function pruneMeta(tree) {
    const used = new Set(tree.topics.flatMap((t) => [t.metaPath, ...t.articles.map((a) => a.path)]));
    for (const key of Object.keys(metaCache)) if (!used.has(key)) delete metaCache[key];
  }

  async function loadTopicMeta(topic) {
    if (topic.info) return topic.info; // 清单模式：构建时已经算好
    const cover = topic.cover ? siteUrl(topic.cover) : '';
    const fallback = { title: topic.name, description: '', order: Infinity, cover };
    if (!topic.metaPath) return fallback;
    try {
      const info = await cached(topic.metaPath, topic.metaSha, async () => JSON.parse(await fetchText(siteUrl(topic.metaPath))));
      return {
        title: String(info.title || '').trim() || topic.name,
        description: String(info.description || '').trim(),
        order: Number.isFinite(+info.order) ? +info.order : Infinity,
        cover,
      };
    } catch {
      return fallback; // 说明文件写错时退回文件夹名，不影响文章列表
    }
  }

  async function loadArticle(article) {
    if (article.info) return article.info; // 清单模式：构建时已经算好，不用再下载文章
    const url = siteUrl(article.path);
    for (let attempt = 0; ; attempt++) {
      try {
        return await cached(article.path, article.sha, async () => readArticle(await fetchHead(url), article));
      } catch (err) {
        const wait = RETRY[attempt];
        if (err.status !== 404 || wait === undefined || isLocal) break;
        await sleep(wait * 1000); // 刚推送的文件可能还在部署，稍后再试
      }
    }
    return { title: stem(article.name), description: '', date: '', tags: [], cover: '', missing: true };
  }

  // 从文章 HTML 里读取列表需要的信息
  function readArticle(doc, article) {
    const content = (sel, attr = 'content') => doc.querySelector(sel)?.getAttribute(attr)?.replace(/\s+/g, ' ').trim() || '';
    const text = (sel) => doc.querySelector(sel)?.textContent.replace(/\s+/g, ' ').trim() || '';
    const cover = content('meta[name="cover" i]');
    const rawDate = content('meta[name="date" i]') || content('meta[property="article:published_time" i]') || content('time[datetime]', 'datetime');

    return {
      title: text('title') || text('h1') || stem(article.name),
      description: content('meta[name="description" i]') || content('meta[property="og:description" i]') || firstParagraph(doc),
      date: /^\d{4}-\d{2}-\d{2}/.exec(rawDate)?.[0] || '',
      tags: [...new Set(content('meta[name="keywords" i]').split(/[,，;；、\s]+/).filter(Boolean))].slice(0, 5),
      cover: cover ? safeUrl(cover, siteUrl(article.path)) : article.cover ? siteUrl(article.cover) : '',
    };
  }

  function firstParagraph(doc) {
    const paragraph = [...doc.querySelectorAll('p')].find((el) => el.textContent.trim());
    return paragraph ? paragraph.textContent.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  }

  // 封面地址只接受 http(s)，相对路径按文章所在位置解析
  function safeUrl(value, base) {
    try {
      const url = new URL(value, base);
      return /^https?:$/.test(url.protocol) ? url.href : '';
    } catch {
      return '';
    }
  }

  // ---------- 页面渲染 ----------
  function render() {
    const gen = ++state.gen; // 每次重绘递增，用来丢弃过期的异步结果
    const name = route();
    document.body.classList.toggle('is-home', !name); // 首页显示顶部柔光
    app.classList.toggle('wrap--narrow', Boolean(name));
    document.title = SITE_TITLE;
    if (name !== state.route) {
      state.route = name;
      window.scrollTo(0, 0); // 只在切换页面时回到顶部，后台更新不打断阅读位置
    }
    if (name) renderTopic(gen, name);
    else renderHome(gen);
  }

  async function renderHome(gen) {
    const topics = state.tree.topics;
    app.innerHTML = skeleton(Math.min(topics.length, 6));
    const infos = await Promise.all(topics.map(loadTopicMeta)); // 命中缓存时瞬间完成
    if (gen !== state.gen) return;
    const list = topics.map((topic, index) => ({ topic, info: infos[index] }));
    list.sort((a, b) => a.info.order - b.info.order || byName(a.info.title, b.info.title));
    app.innerHTML = notices() + homeView(list);
    // 封面文件缺失时不留一张裂图，退回首字图标那一版
    for (const img of app.querySelectorAll('.topic__cover img')) {
      img.addEventListener('error', () => {
        const card = img.closest('.topic');
        const body = card?.querySelector('.topic__body');
        const title = card?.querySelector('.topic__name')?.textContent || '';
        img.closest('.topic__cover')?.remove();
        if (!card || !body) return;
        const foot = body.querySelector('.topic__foot');
        card.classList.add('topic--plain');
        body.insertAdjacentHTML('afterbegin', `<div class="topic__top">${avatar(title)}${foot ? foot.innerHTML : ''}</div>`);
        foot?.remove();
      });
    }
  }

  async function renderTopic(gen, name) {
    const topic = state.tree.topics.find((t) => t.name === name);
    if (!topic) {
      app.innerHTML = statusView('没有找到这个主题', '它可能已被重命名或删除。', '<a class="btn btn--primary" href="#/">返回首页</a>', ICON.home);
      return;
    }
    app.innerHTML = notices() + topicView(topic, { title: topic.name, description: '' });
    const info = await loadTopicMeta(topic);
    if (gen !== state.gen) return;
    document.title = `${info.title} · ${SITE_TITLE}`;
    app.innerHTML = notices() + topicView(topic, info);

    const list = app.querySelector('.list');
    if (!list) return;
    const rows = [...list.querySelectorAll('.entry')];
    const loaded = [];
    await pool(topic.articles, CONCURRENCY, async (article, index) => {
      const meta = await loadArticle(article);
      if (gen !== state.gen) return;
      fill(rows[index], meta);
      loaded.push({ row: rows[index], meta });
    });
    if (gen !== state.gen) return;
    sortByDate(list, loaded);
  }

  function route() {
    const raw = location.hash.replace(/^#\/?/, ''); // 首页：#/  主题页：#/主题名
    try {
      return raw ? decodeURIComponent(raw) : '';
    } catch {
      return raw;
    }
  }

  function homeView(list) {
    const total = list.reduce((sum, item) => sum + item.topic.articles.length, 0);
    const hero = `<section class="hero">
        <h1 class="hero__title">${esc(SITE_TAGLINE)}</h1>
        ${list.length ? `<p class="hero__meta">${list.length} 个主题 · ${total} 篇文章</p>` : ''}
      </section>`;
    if (!list.length) {
      return hero + statusView(
        '还没有主题',
        '在仓库根目录新建一个文件夹（就是一个主题），把 HTML 文件放进去。推送后刷新页面，就会出现在这里。',
        repoAction('前往仓库上传'),
      );
    }
    return hero + `<section class="topics">${list.map(topicCard).join('')}</section>`;
  }

  function topicCard({ topic, info }, index) {
    const href = topicUrl(topic.name);
    const delay = `animation-delay:${Math.min(index * 40, 400)}ms`;
    const count = `<span class="topic__count">${topic.articles.length} 篇${ICON.arrow}</span>`;
    const title = `<h2 class="topic__name">${esc(info.title)}</h2>`;
    const desc = info.description ? `<p class="topic__desc">${esc(info.description)}</p>` : '';
    // 有封面就换成“大图打头”的卡片，没有则保持首字图标那一版
    if (info.cover) {
      return `<a class="topic topic--cover reveal" href="${href}" style="${delay}">
        <div class="topic__cover"><img src="${esc(info.cover)}" alt="" loading="lazy" decoding="async"></div>
        <div class="topic__body">${title}${desc}<div class="topic__foot">${count}</div></div>
      </a>`;
    }
    return `<a class="topic reveal" href="${href}" style="${delay}">
        <div class="topic__top">${avatar(info.title)}${count}</div>
        ${title}
        ${desc}
      </a>`;
  }

  function topicView(topic, info) {
    const crumb = `<nav class="crumbs" aria-label="位置"><a href="#/">首页</a>${ICON.chevron}<span aria-current="page">${esc(info.title)}</span></nav>`;
    const head = `<header class="topic-head">${avatar(info.title, true)}
        <div><h1 class="topic-head__title">${esc(info.title)}</h1>
        <p class="topic-head__meta">共 ${topic.articles.length} 篇文章</p></div>
      </header>${info.description ? `<p class="topic-head__desc">${esc(info.description)}</p>` : ''}`;
    if (!topic.articles.length) {
      return crumb + head + statusView('这个主题下还没有文章', `把 HTML 文件直接放进 <code>${esc(topic.name)}/</code> 文件夹即可（子文件夹里的不算）。推送后刷新页面。`, repoAction('前往仓库上传'), ICON.file);
    }
    return crumb + head + `<section class="list">${topic.articles.map(entrySkeleton).join('')}</section>`;
  }

  function entrySkeleton(article) {
    return `<a class="entry is-loading" href="${esc(siteUrl(article.path))}">
        <div class="entry__body"><div class="sk sk--title"></div><div class="sk sk--desc"></div><div class="sk sk--more"></div></div>
        ${article.cover ? '<div class="entry__thumb sk"></div>' : ''}
      </a>`;
  }

  function fill(row, meta) {
    const parts = [];
    if (meta.date) parts.push(`<time datetime="${esc(meta.date)}">${esc(meta.date)}</time>`);
    parts.push(...meta.tags.map((tag) => `<span class="tag">${esc(tag)}</span>`));
    if (meta.missing) parts.push('<span class="entry__warn">暂时无法读取</span>');
    row.innerHTML = `<div class="entry__body">
        <h3 class="entry__title">${esc(meta.title)}</h3>
        ${meta.description ? `<p class="entry__desc">${esc(meta.description)}</p>` : ''}
        <div class="entry__meta">${parts.join('')}</div>
      </div>
      ${meta.cover ? `<img class="entry__thumb" src="${esc(meta.cover)}" alt="" loading="lazy" decoding="async">` : ''}`;
    // 封面地址失效时不留一张裂图
    row.querySelector('img')?.addEventListener('error', (event) => event.target.remove());
    row.classList.remove('is-loading');
  }

  // 有日期的按日期倒序在前，没有日期的按标题排在后面
  function sortByDate(list, loaded) {
    const sorted = [...loaded].sort((a, b) => {
      if (a.meta.date !== b.meta.date) {
        if (a.meta.date && b.meta.date) return a.meta.date < b.meta.date ? 1 : -1;
        return a.meta.date ? -1 : 1;
      }
      return byName(a.meta.title, b.meta.title);
    });
    if (sorted.some((item, index) => item !== loaded[index])) {
      for (const { row } of sorted) list.appendChild(row); // appendChild 会移动已有节点
    }
  }

  function avatar(title, large) {
    const initial = Array.from(title.trim())[0] || '?';
    return `<span class="avatar${large ? ' avatar--lg' : ''}" data-tone="${tone(title)}" aria-hidden="true">${esc(initial.toUpperCase())}</span>`;
  }

  function tone(text) {
    let hash = 0;
    for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    return hash % 8;
  }

  function notices() {
    const html = [];
    if (state.stale) {
      const cached = `${ago(state.tree.at)}的缓存内容`;
      html.push(state.stale === 'limited'
        ? `GitHub 接口调用次数已达上限，显示的是${cached}。${state.reset > Date.now() ? `预计 ${clock(state.reset)} 恢复。` : ''}`
        : `暂时连不上 GitHub，显示的是${cached}。`);
    }
    if (state.tree.truncated) html.push('仓库文件太多，列表可能不完整。');
    return html.map((text) => `<div class="notice" role="status">${ICON.info}<span>${text}</span></div>`).join('');
  }

  const ago = (timestamp) => {
    const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000));
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return `${minutes} 分钟前`;
    return `${Math.round(minutes / 60)} 小时前`;
  };

  const clock = (timestamp) => new Date(timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

  function statusView(title, text, actions, icon = ICON.folder) {
    return `<section class="state">
        <div class="state__icon">${icon}</div>
        <h1 class="state__title">${title}</h1>
        <p class="state__text">${text}</p>
        ${actions ? `<div class="state__actions">${actions}</div>` : ''}
      </section>`;
  }

  function repoAction(label) {
    if (!repo) return '';
    const url = `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
    return `<a class="btn btn--ghost" href="${url}" target="_blank" rel="noopener">${label}${ICON.external}</a>`;
  }

  function skeleton(count) {
    const card = '<div class="topic topic--sk"><div class="sk sk--avatar"></div><div class="sk sk--lg"></div><div class="sk"></div></div>';
    return `<div class="sk sk--hero"></div><div class="sk sk--meta"></div><section class="topics">${card.repeat(count)}</section>`;
  }

  function showError(kind, reset) {
    const [title, text] = MESSAGES[kind] || MESSAGES.network;
    const when = kind === 'limited' && reset > Date.now() ? `预计 ${clock(reset)} 恢复。` : '';
    app.classList.remove('wrap--narrow');
    document.body.classList.remove('is-home');
    app.innerHTML = statusView(title, text + when, `<button class="btn btn--primary" type="button">${ICON.refresh}重试</button>${repoAction('打开仓库')}`, ICON.alert);
    app.querySelector('button').addEventListener('click', boot);
  }

  async function pool(items, limit, worker) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        await worker(items[index], index);
      }
    }));
  }

  // 顶栏、页脚里跟站点名称和仓库有关的部分
  function renderChrome() {
    for (const el of document.querySelectorAll('[data-site-title]')) el.textContent = SITE_TITLE;
    document.getElementById('year').textContent = new Date().getFullYear();
    if (repo) {
      document.getElementById('nav').innerHTML = `<a class="ghost" href="https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}" target="_blank" rel="noopener">GitHub${ICON.external}</a>`;
    }
  }

  // ---------- 启动 ----------
  async function boot() {
    if (location.protocol === 'file:') return showError('file');

    renderChrome();
    app.innerHTML = skeleton(3);

    // 优先用构建期清单：一个静态文件，不调用任何接口，也就没有次数上限
    try {
      state.tree = await fetchManifest();
      state.stale = false;
      state.reset = 0;
      render();
      return;
    } catch {
      // 清单不存在（仓库还没配置 Actions，或本地还没跑构建脚本）时退回 GitHub 接口
    }

    if (!repo) return showError(isLocal ? 'local' : 'noconfig');

    const cached = read('tree');
    if (cached && Array.isArray(cached.topics)) {
      state.tree = cached; // 先用上次的结果立刻显示，再在后台更新
      render();
      try {
        if (await fetchTree()) render();
      } catch (err) {
        state.stale = err.kind === 'limited' ? 'limited' : 'offline';
        state.reset = err.reset;
        render();
      }
      return;
    }
    try {
      await fetchTree();
    } catch (err) {
      return showError(err.kind || 'network', err.reset);
    }
    render();
  }

  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  window.addEventListener('hashchange', render);
  window.addEventListener('pagehide', flushMeta); // 刚看完列表就刷新或关闭页面时，不丢缓存
  boot();
})();

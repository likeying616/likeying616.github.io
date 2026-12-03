# 目录站

纯静态的目录站点，部署在 GitHub Pages 上。不需要装依赖：把 HTML 文件放进对应的文件夹并推送，首页列表由 GitHub Actions 在发布前自动生成，刷新即可看到。

- 首页自动列出所有主题（根目录下的每个文件夹）
- 点进主题自动列出文章（主题文件夹下的每个 HTML 文件）
- 点文章直接打开原文件
- 标题、摘要、日期等信息从 HTML 文件里读取，不看文件名
- 自动适配深色模式和手机屏幕

## 目录结构

```
.
├── index.html          首页。站点名称、标语在这里改
├── assets/             站点自身的样式和脚本，不要放文章
├── scripts/            构建脚本：扫描仓库生成 _index.json，不要放文章
├── .github/workflows/  推送后自动构建并发布的配置
├── _template.html      文章模板：复制到主题文件夹，改个名字
├── .nojekyll           让 GitHub Pages 原样发布文件，不要删
│
├── Python/             ← 每个文件夹 = 一个主题
│   ├── cover.jpg       ← 有它就作为这个主题在首页的封面（可选）
│   ├── 入门教程.html    ← 文件夹里的 HTML = 一篇文章
│   ├── 进阶笔记.html
│   └── 进阶笔记/       ← 与文章同名的文件夹：放这篇文章的图片、视频
│       ├── cover.jpg   ← 有它就自动作为列表封面（可选）
│       └── 截图.png
└── 摄影/
    └── …
```

`使用指南/` 是一个示例主题，里面的三篇文章就是使用说明，不需要时把整个文件夹删掉即可。

## 部署

1. 在 GitHub 新建一个 **Public** 仓库，把本目录的全部文件推上去。可以用 git：

   ```
   git init
   git add .
   git commit -m "初始化站点"
   git branch -M main
   git remote add origin https://github.com/用户名/仓库名.git
   git push -u origin main
   ```

   也可以在 GitHub 网页上点 Add file → Upload files 直接上传。

2. 仓库的 Settings → Pages → Source 选 **GitHub Actions**（不要选 “Deploy from a branch”）。

3. 推送后到 Actions 页面看 “构建并部署站点” 这一次运行，绿勾后访问 `https://用户名.github.io/仓库名/`。

之后每次推送 `main`，`.github/workflows/deploy.yml` 会依次：检出仓库 → 运行 `node scripts/build-index.mjs` 生成 `_index.json` → 把整个目录作为站点发布。所以仓库里存的始终是“转前”的源文件，访问者拿到的才是“转后”的成品。

部署在 `*.github.io` 上时不需要任何配置，仓库会自动识别。使用自定义域名的话，打开 `index.html`，按注释填写 `owner` 和 `repo`。

站点名称和首页标语，分别改 `index.html` 里的 `<title>` 和 `<meta name="description">`。

## 写文章

复制 `_template.html` 到主题文件夹，改个名字，再修改 `<head>` 里的几行：

| 列表里显示 | 写法 | 不写时 |
| --- | --- | --- |
| 标题 | `<title>文章标题</title>` | 用正文 `<h1>`，再退到文件名 |
| 摘要 | `<meta name="description" content="…">` | 用正文第一段 |
| 日期 | `<meta name="date" content="2026-11-26">` | 排在有日期的文章之后 |
| 标签 | `<meta name="keywords" content="标签一, 标签二">` | 不显示 |
| 封面 | `<meta name="cover" content="图片地址">` | 用同名文件夹里的 `cover.jpg` |

几条规则：

- 以 `.` 或 `_` 开头的文件和文件夹不会被列出，可以用来存草稿。
- 只认主题文件夹下**直接放置**的 HTML 文件，子文件夹用来放图片、视频。
- 文章按日期从新到旧排列；图片、视频放在与文章同名的文件夹里，用相对路径引用。
- 主题默认按名称排序（英文在前，中文按拼音在后）。
- 主题的显示名、简介、顺序可以在主题文件夹里放一个 `_topic.json` 来调整：
  `{ "title": "显示名", "description": "一句简介", "order": 1 }`（`order` 越小越靠前）。
- 主题封面：在主题文件夹里直接放一张 `cover.jpg`（也认 `cover.png` / `cover.webp` / `cover.svg` 等），首页的主题卡片就会用这张图打头。建议 16:9 横图、宽度 800–1200px、压到 200KB 以内；没有这张图时，卡片显示按名称生成的色块首字。主题封面和文章封面互不影响，同名文件夹里的 `cover.jpg` 仍然只属于那一篇文章。同一个目录里同时放了几张 cover 时，按 jpg → webp → png → svg 的顺序取一张。

## 本地预览

先跑一次构建脚本，生成列表清单，再起一个静态服务器：

```
node scripts/build-index.mjs
python -m http.server 8000
```

打开 <http://localhost:8000>。改完文章重新跑一次脚本即可看到变化（`_index.json` 是生成物，已加入 `.gitignore`）。

没有 `_index.json` 时，页面会退回从 GitHub 接口读取清单：这要求仓库已经推送，并在 `index.html` 里填好了 `owner` 和 `repo`（填好后保留即可，线上同样生效）。

不要直接双击 `index.html` 打开，浏览器不允许网页读取 `file://` 下的文件。

## 工作原理

- 首页和主题页要的清单（有哪些主题、每个主题下有哪些文章、各自的标题、摘要、日期、标签、封面）由 `scripts/build-index.mjs` 在发布前算好，写成 `_index.json`。访客打开页面只下载这一个静态文件，不调用任何接口，所以没有次数上限，打开也更快。
- 清单不存在时（例如还没配置 Actions），退回老办法：通过 GitHub 接口读取仓库文件树，再逐篇下载文章开头，从 `<head>` 里取信息。未登录时每个 IP 每小时 60 次，结果缓存在浏览器里。
- 两套办法读的都是同一份 HTML：标题取 `<title>`，摘要取 `<meta name="description">`，读不到再退到正文第一段。

## 常见问题

**推送后没看到？**
先看 Actions 页面：`构建并部署站点` 是否跑完、是否绿勾。构建失败时展开那一步，多半是 `_index.json` 那步报错。Actions 绿了还看不到，就是 Pages 部署还在进行，等几十秒刷新。

**提示“GitHub 接口调用次数已达上限”？**
说明页面没读到 `_index.json`，退回了 GitHub 接口。检查两件事：Settings → Pages → Source 是否选了 **GitHub Actions**；最近一次 Actions 运行是否成功。只要走 Actions，访客完全不会碰这个接口，也就没有 60 次/小时的限制。

**仓库可以是私有的吗？**
不可以。私有仓库的文件清单无法匿名读取，GitHub Pages 托管私有仓库也需要付费账户。

**视频能放多大？**
GitHub 单个文件上限 100MB，站点总体建议 1GB 以内。更大的视频建议压缩，或改放网盘后贴链接。

**`.nojekyll` 是做什么的？**
没有它，GitHub Pages 会按 Jekyll 处理文件：`_` 开头的文件不会被发布，文章里的 `{{ }}` 也会被改写。所以不要删。

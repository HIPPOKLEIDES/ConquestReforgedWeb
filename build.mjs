// Static site builder for conquestreforged.com — zero dependencies, Node 18+.
//   node build.mjs      -> writes ./dist
// Content lives in ./src: Markdown in src/content, structured lists in src/data.

import fs from 'node:fs';
import path from 'node:path';
import { scopeCss } from './wf-scope.mjs';
import { renderConquestItem, renderCatalogItem } from './conquest-render.mjs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const POSTS_PER_PAGE = 2;

const readText = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8');
const readJSON = (...p) => JSON.parse(readText(...p));
const exists = (...p) => fs.existsSync(path.join(SRC, ...p));
const site = readJSON('site.json');
const authors = readJSON('data', 'authors.json');
const warnings = [];
const generated = []; // every URL path we emit, used for the sitemap + link check

// ---------- helpers ----------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtDate = (iso) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

function emit(urlPath, html) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.endsWith('.html') ? urlPath.slice(1) : path.join(urlPath.slice(1), 'index.html');
  const file = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  generated.push(urlPath);
}
function emitRaw(rel, content) {
  const file = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function parseDoc(text) {
  const m = text.replace(/\r/g, '').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: m[2] };
}

// ---------- tiny markdown ----------
function inline(s) {
  s = esc(s);
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => /\.mp4$/.test(src) ? `<video src="${src}" aria-label="${alt}" autoplay muted loop playsinline preload="metadata"></video>` : `<img src="${src}" alt="${alt}" loading="lazy">`);
  s = s.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_, t, u) => {
    const ext = /^https?:/.test(u) ? ' rel="noopener" target="_blank"' : '';
    return `<a href="${u}"${ext}>${t}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/(^|[^*\w])\*([^*]+)\*(?!\w)/g, '$1<em>$2</em>');
  return s;
}

function md(src, shift = 0) {
  const out = [];
  let para = [];
  let list = [];
  let olist = [];
  let olistStart = 1;
  const flush = () => {
    if (para.length) out.push('<p>' + inline(para.join(' ')) + '</p>');
    if (list.length) out.push('<ul>' + list.map((i) => '<li>' + inline(i) + '</li>').join('') + '</ul>');
    if (olist.length) out.push(`<ol${olistStart > 1 ? ` start="${olistStart}"` : ''}>` + olist.map((i) => '<li>' + inline(i) + '</li>').join('') + '</ol>');
    para = []; list = []; olist = []; olistStart = 1;
  };
  for (const raw of src.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { flush(); continue; }
    if ((m = line.match(/^::youtube\[([\w-]+)\]/))) {
      flush();
      out.push(`<div class="embed"><iframe src="https://www.youtube-nocookie.com/embed/${m[1]}" title="YouTube video" loading="lazy" allow="accelerometer; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>`);
      continue;
    }
    if (/^::discord/.test(line)) {
      flush();
      out.push(`<iframe class="discord-widget" src="${esc(site.discordWidget)}" title="Discord server" loading="lazy" sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts"></iframe>`);
      continue;
    }
    if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { flush(); { const lv = Math.min(6, m[1].length + shift); out.push(`<h${lv}>${inline(m[2])}</h${lv}>`); } continue; }
    if (/^---+$/.test(line)) { flush(); out.push('<hr class="rule">'); continue; }
    if ((m = line.match(/^[-*]\s+(.*)$/))) { if (para.length || olist.length) flush(); list.push(m[1]); continue; }
    if ((m = line.match(/^(\d+)\.\s+(.*)$/))) { if (para.length || list.length) flush(); if (!olist.length) olistStart = +m[1]; olist.push(m[2]); continue; }
    if (line.startsWith('<')) { flush(); out.push(line); continue; }
    if (list.length || olist.length) flush();
    para.push(line.trim());
  }
  flush();
  return out.join('\n');
}

const stripTags = (h) => h.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

// ---------- layout ----------
const cssHash = (() => {
  const css = readText('styles.css').replace('{{NYALA}}', site.fonts.nyala).replace('{{POSTER}}', site.homePoster);
  return { css, v: crypto.createHash('md5').update(css).digest('hex').slice(0, 8) };
})();

// Webflow's own stylesheet, re-scoped under .wfs: pages that reproduce original Webflow markup use it
const wfScoped = (() => {
  const f = path.join(SRC, 'clone', 'webflow.css');
  if (!fs.existsSync(f)) return { css: '', v: '0' };
  const css = scopeCss(fs.readFileSync(f, 'utf8')).replace(/https:\/\/cdn\.prod\.website-files\.com\/[^\s"')]+/g, (u) => {
    const name = decodeURIComponent(u).split('?')[0].split('/').pop().replace(/[^\w.\-]+/g, '_');
    return exists('assets/' + name) ? '/assets/' + name : u;
  });
  return { css, v: crypto.createHash('md5').update(css).digest('hex').slice(0, 8) };
})();

// The header, footer and social banner are designed in Webstudio (a shared Slot). Lift them, and the
// Webstudio stylesheet, out of the export so generated pages (news, guides, ...) match exactly.
const wsChrome = (() => {
  const dir = path.join(SRC, 'webstudio');
  const file = ['info/index.html', 'index.html'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  if (!file) return null;
  const html = fs.readFileSync(file, 'utf8');
  const block = (tag, from = 0) => {
    const start = html.indexOf(`<${tag}`, from);
    if (start < 0) return null;
    const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'g');
    re.lastIndex = start;
    let depth = 0, m;
    while ((m = re.exec(html))) {
      depth += m[1] ? -1 : 1;
      if (!depth) return { html: html.slice(start, re.lastIndex), end: re.lastIndex };
    }
    return null;
  };
  const header = block('header'), footer = block('footer');
  if (!header || !footer) return null;
  const banner = block('div', footer.end);
  const css = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)].map((m) => m[0]);
  const bg = html.match(/<img[^>]*66f2fafd978e2b9a9b3ed8d1_background[^>]*>/);
  return { header: header.html, footer: footer.html, banner: banner ? banner.html : '', css, bg: bg ? bg[0] : '' };
})();


// Favicon: the square logo (src/assets/favicon.ico and apple-touch-icon.png, copied to the site root)
const ICON = `<link rel="icon" href="/favicon.ico"><link rel="apple-touch-icon" href="/apple-touch-icon.png">`;
// Background videos in Webstudio pages are hidden on phones (max-width:767px) but autoplay still downloads them.
// The build moves their src to data-src (in the page and in the page bundle React re-renders embeds from); this
// attaches it only on wider screens, once React has re-rendered the page (one download, not two), or once the
// screen gets wider.
// On phones it also takes the src off a copy rendered from an older, cached bundle that still has src.
const BG_VIDEO_JS = `<script>(function(){if(!document.querySelector("video[poster]"))return;var mq=matchMedia("(min-width:768px)"),ready=0,t;function on(){var wide=mq.matches;document.querySelectorAll("video[poster]").forEach(function(v){var s=v.getAttribute("src"),d=v.getAttribute("data-src");if(wide){if(ready&&!s&&d){v.src=d;var p=v.play();if(p&&p.catch)p.catch(function(){})}}else if(s){v.setAttribute("data-src",s);v.removeAttribute("src");v.load()}})}function settle(){clearTimeout(t);t=setTimeout(function(){ready=1;on()},350)}new MutationObserver(function(){on();if(!ready)settle()}).observe(document.body,{childList:true,subtree:true});function go(){settle();setTimeout(function(){ready=1;on()},4000)}if(document.readyState==="complete")go();else addEventListener("load",go);if(mq.addEventListener)mq.addEventListener("change",on);else mq.addListener(on);on()})();</script>`;
// Small corrections applied on top of the Webstudio chrome (footer link spacing, search button position, current-page glow)
const FIX_CSS = `<style id="cr-fix">header{z-index:60!important;overflow-x:clip}@media(min-width:901px){footer a[href="/team"],footer a[href="/faq"],footer a[href="/guides"]{position:absolute!important;top:13px;transform:translateX(-50%);margin:0!important;text-align:center}footer a[href="/team"]{left:calc(50% - 328px)}footer a[href="/faq"]{left:calc(50% - 161.5px)}footer a[href="/guides"]{left:calc(50% + .5px)}footer a[href*="patreon.com"]{position:absolute!important;top:13px;left:calc(50% + 308.5px);margin:0!important}form.crsearch{left:calc(50% + 150px)!important;bottom:-2px!important}}body>div:not(.wfs) a[href^="https://x.com/conreforged"],body>div:not(.wfs) a[href^="https://www.instagram.com/conquest_studios"],body>div:not(.wfs) a[href^="https://discord.gg/ZagrZvn"],body>div:not(.wfs) a[href^="https://t.co/bE0dNvNgWQ"]{transition:transform .2s cubic-bezier(0,-1.309,.965,1.948)!important}body>div:not(.wfs) a[href^="https://x.com/conreforged"]:hover,body>div:not(.wfs) a[href^="https://www.instagram.com/conquest_studios"]:hover,body>div:not(.wfs) a[href^="https://discord.gg/ZagrZvn"]:hover,body>div:not(.wfs) a[href^="https://t.co/bE0dNvNgWQ"]:hover{transform:scale(1.1) rotate(9deg)!important}body>div:not(.wfs) a[href^="https://x.com/conreforged"]:active,body>div:not(.wfs) a[href^="https://www.instagram.com/conquest_studios"]:active,body>div:not(.wfs) a[href^="https://discord.gg/ZagrZvn"]:active,body>div:not(.wfs) a[href^="https://t.co/bE0dNvNgWQ"]:active{transform:rotate(18deg)!important}footer a.cr-cur{text-shadow:0 0 21px #d6ff00}@keyframes crwig{0%{transform:translateX(0)}4%{transform:translateX(-2px)}8%{transform:translateX(2px)}12%,100%{transform:translateX(0)}}footer a[href*="patreon.com"]{animation:crwig 4.6s ease-out infinite}footer a[href*="patreon.com"]:hover span{color:#c5aa1b!important}</style>`;
const FIX_JS = `<script>(function(){function m(){var p=location.pathname.replace(/[/]$/,'')||'/';document.querySelectorAll('footer a').forEach(function(a){var h=a.getAttribute('href')||'';if(h.charAt(0)==='/'&&(p===h||p.indexOf(h+'/')===0))a.classList.add('cr-cur')})}m();addEventListener('load',function(){m();setTimeout(m,1500)});var C='/assets/64b16032f3b0772af5734936_patreon_close.webp',O='/assets/64b16571895fa3705e97f68d_patreon_open.webp';new Image().src=O;function sw(e,src){var a=e.target.closest&&e.target.closest('footer a[href*="patreon.com"]');if(!a||(e.relatedTarget&&a.contains(e.relatedTarget)))return;var i=a.querySelector('img');if(i){i.removeAttribute('srcset');i.src=src}}document.addEventListener('mouseover',function(e){sw(e,O)});document.addEventListener('mouseout',function(e){sw(e,C)})})();</script>`;
// 'Back to the landing page' link in the top left, as on the Historia and Persona pages (same look as .pz-home).
// Added by script once the page has loaded, so Webstudio's React never sees it.
const homeLink = (logo, label) => `<style>.cr-home{position:absolute;top:18px;left:22px;z-index:100001;display:flex;align-items:center;gap:10px;text-decoration:none!important;font:1.15rem/1 'Nyala 0','Times New Roman',serif;letter-spacing:.04em;color:#f1e4cc!important;text-shadow:0 1px 0 #000,0 0 8px rgba(0,0,0,.85)}.cr-home img{width:44px;height:44px;margin:0;max-width:none}.cr-home:hover{color:#e9a64a!important}.cr-home.cr-compact{font-size:0;gap:0}.cr-home.cr-beside{top:23px}.cr-home.cr-beside img{width:32px;height:32px}@media(max-width:600px){.cr-home{top:12px;left:12px;font-size:0;gap:0}.cr-home img{width:36px;height:36px}}</style><script>(function(){function add(){if(document.querySelector('.cr-home'))return;var a=document.createElement('a');a.className='cr-home';a.href='/';a.setAttribute('aria-label','Back to the landing page');a.innerHTML='<img src="${logo}" alt="" width="44" height="44"><span>${esc(label)}</span>';document.body.appendChild(a);fit()}
// logo only (no text) when the text would run into anything else in the corner; beside a mobile menu button, sit right of it
function fit(){var a=document.querySelector('.cr-home');if(!a)return;a.classList.remove('cr-compact','cr-beside');a.style.left='';var m=null;document.querySelectorAll('summary,.w-nav-button,button').forEach(function(s){if(m)return;var l=(s.getAttribute('aria-label')||s.textContent||'').trim();var r=s.getBoundingClientRect();if(/menu/i.test(l)&&r.width&&r.top<80&&r.left<120)m=r});if(m){a.classList.add('cr-compact','cr-beside');a.style.left=Math.round(m.right+6)+'px';return}var t=a.getBoundingClientRect(),hit=false;document.querySelectorAll('a,button,summary,h1,h2,img,form,input').forEach(function(e){if(hit||a.contains(e)||e.contains(a))return;var r=e.getBoundingClientRect();if(!r.width||!r.height||r.width>innerWidth*.6||r.height>innerHeight*.6)return;var s=getComputedStyle(e);if(s.visibility==='hidden'||+s.opacity===0||s.display==='none')return;if(r.left<t.right+12&&r.right>t.left&&r.top<t.bottom+4&&r.bottom>t.top-4)hit=true});a.classList.toggle('cr-compact',hit)}if(document.readyState==='complete')add();else addEventListener('load',add);setTimeout(function(){add();fit()},2500);addEventListener('resize',fit)})();</script>`;

function layout({ title, description, body, urlPath, home = false, ogImage, rawTitle = '', htmlAttrs = '' }) {
  const full = rawTitle || (title === site.name ? title : `${title} | ${site.name}`);
  const canonical = site.url + (urlPath === '/' ? '' : urlPath);
  if (wsChrome) {
    return `<!doctype html>
<html lang="en"${htmlAttrs}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(full)}</title>
<meta name="description" content="${esc(description || site.description)}">
<link rel="canonical" href="${canonical}">
${ICON}
<link rel="alternate" type="application/rss+xml" title="${esc(site.name)} News" href="/news/rss.xml">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(full)}">
<meta property="og:description" content="${esc(description || site.description)}">
<meta property="og:image" content="${ogImage || site.logo}">
<meta name="twitter:card" content="summary_large_image">
${wsChrome.css.join('\n')}
${body.includes('class="wfs ') ? `<link rel="stylesheet" href="/assets/wf-scoped.css?v=${wfScoped.v}">` : ''}
<link rel="stylesheet" href="/styles.css?v=${cssHash.v}">
${FIX_CSS}
</head>
<body class="ws">
${wsChrome.bg}
${wsChrome.header}
${body}
${wsChrome.footer}
${wsChrome.banner}
${FIX_JS}
</body>
</html>
`;
  }
  const link = (l) => {
    const ext = /^https?:/.test(l.href);
    const cur = !ext && (urlPath === l.href || urlPath.startsWith(l.href + '/')) ? ' aria-current="page"' : '';
    return `<a class="nav-btn" href="${l.href}"${cur}${ext ? ' rel="noopener" target="_blank"' : ''}>${esc(l.label)}</a>`;
  };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(full)}</title>
<meta name="description" content="${esc(description || site.description)}">
<link rel="canonical" href="${canonical}">
${ICON}
<link rel="alternate" type="application/rss+xml" title="${esc(site.name)} News" href="/news/rss.xml">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(full)}">
<meta property="og:description" content="${esc(description || site.description)}">
<meta property="og:image" content="${ogImage || site.logo}">
<meta name="twitter:card" content="summary_large_image">
<link rel="preload" href="${site.fonts.nyala}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/styles.css?v=${cssHash.v}">
</head>
<body${home ? ' class="home"' : ''}>
${home ? `<div class="home-bg" aria-hidden="true"><video autoplay muted loop playsinline preload="metadata" poster="${site.homePoster}"><source src="${site.homeVideo}" type="video/mp4"></video></div>` : ''}
<header class="site-header">
  <div class="bar">
    <nav class="nav-group left" aria-label="Main">${site.navLeft.map(link).join('')}</nav>
    <a class="logo-link" href="/" aria-label="${esc(site.name)} home"><img src="${site.logo}" alt="${esc(site.name)}" width="118" height="118"></a>
    <nav class="nav-group right" aria-label="Community">${site.navRight.map(link).join('')}</nav>
  </div>
  <img class="header-decor" src="${site.headerDecor}" alt="">
  <div class="socials-col">${site.socials.map((s) => `<a href="${s.href}" rel="noopener" target="_blank" aria-label="${esc(s.label)}"><img src="${s.img}" alt="${esc(s.label)}"></a>`).join('')}</div>
</header>
${body}
<footer class="site-footer">
  <img class="footer-decor" src="${site.footerDecor}" alt="">
  <div class="bar">
    ${site.footerLinks.map((l) => `<a class="foot-btn" href="${l.href}">${esc(l.label)}</a>`).join('')}
    <a class="patreon-chest" href="${site.patreon.href}" rel="noopener" target="_blank" style="background-image:url('${site.patreon.img}')" aria-label="Support us on Patreon"><span>Patreon</span></a>
  </div>
</footer>
</body>
</html>
`;
}

const wfPage = (inner) => `<div class="wfs wfs-page"><div class="content">${inner}</div></div>`;
const page = (heading, inner) => `<main class="page">\n${heading ? `<h1 class="heading">${esc(heading)}</h1>\n` : ''}${inner}\n</main>`;

// ---------- pages from markdown ----------
function buildMarkdownPage(file, urlPath) {
  const { meta, body } = parseDoc(readText('content', 'pages', file));
  emit(urlPath, layout({ title: meta.title, description: meta.description, urlPath, body: page(meta.heading, md(body)) }));
}

// ---------- home ----------
function buildHome() {
  const s = site.homeSplash;
  const body = `<main class="home-main">
  <a class="splash" href="${s.href}"><img src="${s.image}" alt="Update" width="400"><p>${esc(s.text)}</p></a>
  <nav class="hex-row" aria-label="Quick links">
    ${site.homeButtons.map((b) => `<a class="hex" href="${b.href}" style="width:${b.size}px"><img src="${b.img}" alt=""><span>${esc(b.label)}</span></a>`).join('\n    ')}
  </nav>
</main>`;
  emit('/', layout({ title: site.name, description: site.description, urlPath: '/', home: true, body }));
}

// ---------- news ----------
function loadPosts() {
  const dir = path.join(SRC, 'content', 'news');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
    const { meta, body } = parseDoc(fs.readFileSync(path.join(dir, f), 'utf8'));
    const slug = f.replace(/\.md$/, '');
    const html = md(body);
    const firstP = [...html.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((x) => x[1]).find((x) => stripTags(x).trim().length > 40) || '';
    return { ...meta, slug, html, excerpt: meta.excerpt || stripTags(firstP).slice(0, 260) };
  }).sort((a, b) => b.date.localeCompare(a.date) || b.slug.localeCompare(a.slug));
}

const catColor = (slug) => (site.newsCategories.find((c) => c.slug === slug) || {}).color || '#90d400';
// YouTube embeds in news bodies use the original Webflow rich-text video markup
const richVideo = (html) => html.replace(/<div class="embed"><iframe src="([^"]+)"[^>]*><\/iframe><\/div>/g, (m, src) => `<figure style="padding-bottom:33.723653395784545%" class="w-richtext-align-center w-richtext-figure-type-video"><div><iframe src="${src}" scrolling="no" frameborder="0" allowfullscreen="true"></iframe></div></figure>`);
const tweet = (p) => `<div class="html-embed-5 w-embed w-script"><div><a href="https://twitter.com/share?ref_src=twsrc%5Etfw" class="twitter-share-button" data-size="large" data-text="Check out the latest article ${esc(p.title)} at Conquestreforged.com/news " data-via="ConReforged" data-hashtags="weareconquest" data-show-count="false">Tweet</a></div></div>`;
const TWITTER_JS = '<script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>';
const rssLink = `<a href="/news/rss.xml" class="link-block-11 w-inline-block"><img src="${site.wfIcons.rss}" width="30" height="30" alt="rss feed" class="image-49"></a>`;
function newsItem(p) {
  const a = authors[p.author] || {};
  const col = catColor(p.categorySlug);
  return `<div role="listitem" class="collection-item w-dyn-item"><div class="w-clearfix"><div class="div-block-77"><div class="div-block-78 w-clearfix"><div class="div-block-79"><div class="text-block-7">posted by:</div>${a.avatar ? `<img width="20" src="${a.avatar}" alt="${esc(p.author)}" class="image-34">` : ''}<div class="text-block-5">${esc(p.author || '')}</div></div><div class="text-block-6 link">${esc(a.role || '')}</div></div><div class="div-block-76 w-clearfix"><div class="text-block-3">${fmtDate(p.date)}</div><div style="background-color:${col}" class="text-block-4">${esc(p.category || '')}</div></div></div><a href="/news/${p.slug}" class="heading-3 w-inline-block w-clearfix"><h3 class="heading-3 text-copy">${esc(p.title)}</h3></a><div style="border-color:${col};background-color:${col}" class="div-block-17"></div><div class="rich-text-block-2 w-richtext">${richVideo(p.html)}</div><div class="div-block-95">${tweet(p)}${rssLink}</div></div></div>`;
}
function newsTabs(active) {
  return `<div class="div-block-150"><a href="/news" class="button-10 w-button${active === 'all' ? ' w--current' : ''}">All News</a><div class="collection-list-wrapper-10 w-dyn-list"><div role="list" class="collection-list-9 w-dyn-items">${site.newsCategories.map((c) => `<div role="listitem" class="collection-item-11 w-dyn-item"><a style="color:${c.color}" href="/news-category/${c.slug}" class="button-9 w-button${active === c.slug ? ' w--current' : ''}">${esc(c.label)}</a></div>`).join('')}</div></div></div>`;
}
function newsList(heading, active, slice, pager) {
  return wfPage(`<div class="div-block-8 w-clearfix"><div class="div-block-10 w-clearfix"><h1 class="heading"><strong class="bold-text-2">${esc(heading)}</strong></h1><div class="div-block-13">${newsTabs(active)}</div><div class="collection-list-wrapper w-dyn-list"><div role="list" class="w-clearfix w-dyn-items">${slice.map(newsItem).join('')}</div>${pager}</div></div></div>${TWITTER_JS}`);
}
const wfPager = (n, pages, base) => pages > 1 ? `<div role="navigation" aria-label="List" class="w-pagination-wrapper">${n > 1 ? `<a href="${n === 2 ? base : `${base}/page/${n - 1}`}" aria-label="Previous Page" class="w-pagination-previous"><svg class="w-pagination-previous-icon" height="12px" width="12px" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" transform="translate(0, 1)"><path fill="none" stroke="currentColor" fill-rule="evenodd" d="M8 10L4 6l4-4"></path></svg><div class="w-inline-block">Previous</div></a>` : ''}${n < pages ? `<a href="${base}/page/${n + 1}" aria-label="Next Page" class="w-pagination-next"><div class="w-inline-block">Next</div><svg class="w-pagination-next-icon" height="12px" width="12px" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" transform="translate(0, 1)"><path fill="none" stroke="currentColor" fill-rule="evenodd" d="M4 2l4 4-4 4"></path></svg></a>` : ''}</div>` : '';

function buildNews(posts) {
  const pages = Math.max(1, Math.ceil(posts.length / POSTS_PER_PAGE));
  for (let n = 1; n <= pages; n++) {
    const slice = posts.slice((n - 1) * POSTS_PER_PAGE, n * POSTS_PER_PAGE);
    const urlPath = n === 1 ? '/news' : `/news/page/${n}`;
    emit(urlPath, layout({ title: n === 1 ? 'News' : `News (page ${n})`, description: 'Get the latest news about Conquest Reforged right from the source!', urlPath, body: newsList('Latest News', 'all', slice, wfPager(n, pages, '/news')) }));
  }
  posts.forEach((p) => {
    const urlPath = `/news/${p.slug}`;
    const body = wfPage(`<div class="div-block-8 w-clearfix"><h1 id="Headline" class="heading">${esc(p.title)}</h1><div class="div-block-12-copy"><div class="div-block-165"><div class="div-block-164"><div style="background-color:${catColor(p.categorySlug)}" class="text-block-2-copy w-clearfix">  </div><div class="text-block-2 w-clearfix"> written by </div><a href="/news" class="link-block-19 w-inline-block"><div class="text-block-2 w-clearfix">${esc(p.author || '')}</div></a><div class="text-block-2 w-clearfix"> on </div><div class="text-block-2 w-clearfix">${fmtDate(p.date)}</div></div><div class="div-block-166"></div><div><div class="rich-text-block-10 w-richtext">${richVideo(p.html)}</div><div class="div-block-95">${tweet(p)}${rssLink}</div><a href="#Headline" class="button-12 w-button">Back to top</a></div></div></div></div>${TWITTER_JS}`);
    emit(urlPath, layout({ title: p.title, description: p.excerpt, urlPath, body }));
  });
  for (const c of site.newsCategories) {
    const list = posts.filter((p) => p.categorySlug === c.slug);
    const pg = Math.max(1, Math.ceil(list.length / POSTS_PER_PAGE));
    for (let n = 1; n <= pg; n++) {
      const urlPath = n === 1 ? `/news-category/${c.slug}` : `/news-category/${c.slug}/page/${n}`;
      emit(urlPath, layout({ title: c.label, description: `Conquest Reforged news: ${c.label}`, urlPath, body: newsList('Latest News', c.slug, list.slice((n - 1) * POSTS_PER_PAGE, n * POSTS_PER_PAGE), wfPager(n, pg, `/news-category/${c.slug}`)) }));
    }
  }
  const rssItems = posts.slice(0, 20).map((p) => `<item><title>${esc(p.title)}</title><link>${site.url}/news/${p.slug}</link><guid>${site.url}/news/${p.slug}</guid><pubDate>${new Date(p.date + 'T12:00:00Z').toUTCString()}</pubDate><description>${esc(p.excerpt)}</description></item>`).join('');
  emitRaw('news/rss.xml', `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${esc(site.name)} News</title><link>${site.url}/news</link><description>${esc(site.description)}</description>${rssItems}</channel></rss>`);
}

const richImages = (html) => html.replace(/<p>\s*(<img [^>]*>)\s*<\/p>/g, '<figure class="w-richtext-align-center w-richtext-figure-type-image"><div>$1</div></figure>');
const rich = (html) => richImages(richVideo(html));
const catTabs = (base, cats, active, allLabel) => `<div class="collection-list-wrapper-6 w-dyn-list"><div role="list" class="collection-list-4 w-dyn-items"><div role="listitem" class="collection-item-6 w-dyn-item"><a href="${base.all}" class="button-3 xxx w-button">${allLabel}</a></div>${cats.map((c) => `<div role="listitem" class="collection-item-6 w-dyn-item"><a href="${base.prefix}/${c.slug}" class="button-3 xxx w-button${active === c.slug ? ' w--current' : ''}">${esc(c.label)}</a></div>`).join('')}</div></div>`;
const wfHead = (h1, extra = '') => `<div class="div-block-64${extra}"><h1 class="heading"><strong class="bold-text-2">${esc(h1)}</strong></h1></div><div class="div-block-13"></div>`;
const LIGHTBOX = `<script>(function(){var l=document.querySelectorAll('.w-lightbox');if(!l.length)return;var o=document.createElement('div');o.style.cssText='position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.9);display:none;align-items:center;justify-content:center;cursor:zoom-out';var im=document.createElement('img');im.style.cssText='max-width:94vw;max-height:94vh;box-shadow:0 0 30px #000';o.appendChild(im);document.body.appendChild(o);var imgs=[].map.call(l,function(a){return a.querySelector('img').src}),cur=0;function show(i){cur=(i+imgs.length)%imgs.length;im.src=imgs[cur];o.style.display='flex'}o.addEventListener('click',function(){o.style.display='none'});addEventListener('keydown',function(e){if(o.style.display!=='flex')return;if(e.key==='Escape')o.style.display='none';if(e.key==='ArrowRight')show(cur+1);if(e.key==='ArrowLeft')show(cur-1)});[].forEach.call(l,function(a,i){a.addEventListener('click',function(e){e.preventDefault();show(i)})})})();</script>`;

// ---------- showcases ----------
function buildShowcases() {
  const items = readJSON('data', 'showcases.json');
  const cats = readJSON('data', 'showcase-categories.json');
  const thumbOf = (it) => it.thumb || (it.gallery && it.gallery[0]) || site.fallbackThumb;
  const featuredCard = (it) => `<div role="listitem" class="collection-item-14 w-dyn-item w-col w-col-6"><div class="div-block-181"><div class="div-block-177"><img src="${thumbOf(it)}" alt="" class="image-70"></div><div class="div-block-179"><div class="div-block-50-copy"><h1 class="heading-5-copy name">${esc(it.title)}</h1><div class="div-block-180"><div class="text-block-37">made by</div><div class="text-block-38">${esc(it.author)}</div></div><div class="text-block-40">${fmtDate(it.date)}</div></div></div></div><a href="/showcase/${it.slug}" class="link-block-22 w-inline-block"></a></div>`;
  const smallCard = (it) => `<div role="listitem" class="collection-item-2 w-dyn-item"><a href="/showcase/${it.slug}" class="link-block-21 w-inline-block"><div class="div-block-30"><div class="div-block-31"><div class="div-block-50-copy-copy"><div class="div-block-183"><h1 class="heading-5-copy name">${esc(it.title)}</h1><div class="text-block-37">made by</div><div class="text-block-38">${esc(it.author)}</div></div></div></div><div title="submit" style="background-image:url(&quot;${thumbOf(it)}&quot;)" class="div-block-49-copy"></div><div class="text-block-40-copy">${fmtDate(it.date)}</div></div></a><div class="div-block-48-showcase"><img src="${site.fallbackThumb}" alt="" class="image-32"><div class="text-block-16">Want a chance to be featured? Tweet us your build with <a href="https://twitter.com/hashtag/weareconquest?src=hashtag_click" target="_blank">#WeAreConquest</a> or join our <a href="https://discord.gg/ZagrZvn" target="_blank">Discord</a>.</div></div></div>`;
  const tabs = (a) => catTabs({ all: '/showcases', prefix: '/showcase-categories' }, cats, a, 'All Categories');
  emit('/showcases', layout({ title: 'Community Showcases', description: 'Check out some of these awesome projects', urlPath: '/showcases', body: wfPage(`<div class="div-block-8 w-clearfix">${wfHead('Community Showcases')}${tabs('all')}<div class="div-block-13"></div><div class="collection-list-wrapper-14 w-dyn-list"><div role="list" class="collection-list-12 w-dyn-items w-row">${items.slice(0, 2).map(featuredCard).join('')}</div></div><div class="div-block-182"><div class="collection-list-wrapper-2 w-dyn-list"><div role="list" class="collection-list w-dyn-items">${items.slice(2).map(smallCard).join('')}</div></div></div></div>`) }));
  for (const c of cats) {
    const list = items.filter((it) => (it.cats || []).includes(c.slug));
    emit(`/showcase-categories/${c.slug}`, layout({ title: c.label, description: `Community showcases: ${c.label}`, urlPath: `/showcase-categories/${c.slug}`, body: wfPage(`<div class="div-block-8 w-clearfix">${wfHead('Community Showcases')}${tabs(c.slug)}<div class="div-block-13"></div><div class="collection-list-wrapper-2 w-dyn-list"><div role="list" class="collection-list w-dyn-items">${list.map(smallCard).join('')}</div></div></div>`) }));
  }
  items.forEach((it, i) => {
    if (!exists('content', 'showcase', it.slug + '.md')) return;
    const { body } = parseDoc(readText('content', 'showcase', it.slug + '.md'));
    const older = items[i + 1], newer = items[i - 1];
    const gallery = (it.gallery && it.gallery.length ? it.gallery : [thumbOf(it)]);
    const author = it.authorLink ? `<a href="${esc(it.authorLink)}" class="link-block-23 w-inline-block"><div class="text-block-42">${esc(it.author)}</div></a>` : `<div class="text-block-42">${esc(it.author)}</div>`;
    const title = it.link ? `<a href="${esc(it.link)}" class="link-block-25 w-inline-block"><h1 class="heading-copy">${esc(it.title)}</h1></a>` : `<h1 class="heading-copy">${esc(it.title)}</h1>`;
    const more = items.slice(0, 4).map((m) => `<div role="listitem" class="collection-item-17 w-dyn-item w-col w-col-3"><a href="/showcase/${m.slug}" class="link-block-24 w-inline-block${m.slug === it.slug ? ' w--current' : ''}"><img src="${thumbOf(m)}" alt="" class="image-74"><div class="text-block-47">${esc(m.title)}</div><div class="text-block-48">${fmtDate(m.date)}</div></a></div>`).join('');
    const inner = `<div class="div-block-8 w-clearfix"><div class="div-block-64 fix"><div class="div-block-192">${title}<div class="div-block-184"><div class="text-block-41">a project by</div>${author}</div></div></div><div class="div-block-13"></div><div class="div-block-188"><div class="text-block-43">Published: </div><div class="text-block-44">${fmtDate(it.date)}</div></div><div class="div-block-186"></div><img src="${gallery[0]}" alt="" class="image-75"><div class="collection-list-wrapper-16 w-dyn-list"><div role="list" class="collection-list-13 w-dyn-items">${gallery.map((g) => `<div role="listitem" class="collection-item-15 w-dyn-item w-dyn-repeater-item"><a href="#" class="lightbox-link-3 w-inline-block w-lightbox"><img src="${g}" alt="" class="image-73"><img src="${g}" alt="" class="showcase-image"><img src="${g}" alt="" class="showcase-image-copy"><img src="${g}" alt="" class="image-72"></a></div>`).join('')}</div></div><div class="rich-text-block-11 w-richtext">${rich(md(body))}</div><div class="collection-list-wrapper-17 w-dyn-list"><div role="list" class="collection-list-15 w-dyn-items">${(it.cats || []).map((s) => { const c = cats.find((x) => x.slug === s); return c ? `<div role="listitem" class="collection-item-16 w-dyn-item"><a href="/showcase-categories/${s}" class="w-inline-block"><div class="text-block-45">${esc(c.label)}</div></a></div>` : ''; }).join('')}</div></div><div class="div-block-13"></div><div class="div-block-189"><div class="div-block-191">${older ? `<a href="/showcase/${older.slug}" class="button-14 w-button">previous Project</a>` : ''}</div><div class="div-block-190">${newer ? `<a href="/showcase/${newer.slug}" class="button-13 w-button">next Project</a>` : ''}</div></div><div class="collection-list-wrapper-19 w-dyn-list"><div role="list" class="collection-list-17 w-dyn-items w-row">${more}</div></div></div>${LIGHTBOX}`;
    emit(`/showcase/${it.slug}`, layout({ title: it.title, description: `${it.title}, made by ${it.author}`, urlPath: `/showcase/${it.slug}`, ogImage: thumbOf(it), body: wfPage(inner) }));
  });
}

// ---------- servers ----------
function buildServers() {
  const items = readJSON('data', 'servers.json');
  const cats = readJSON('data', 'server-categories.json');
  const ic = site.wfIcons;
  const card = (s) => {
    const link = s.cta ? `<a href="/servers/${s.slug}" class="link-block-5 w-inline-block w-condition-invisible">` : `<a href="/servers/${s.slug}" class="link-block-5 w-inline-block">`;
    return `<div role="listitem" class="collection-item-2-copy w-clearfix w-dyn-item w-col w-col-6">${link}<div class="div-block-30"><div class="div-block-31"><div class="div-block-50"><h1 title="Name of the server" class="heading-5 name${s.cta ? ' w-condition-invisible' : ''}">${esc(s.name)}</h1><div title="categories" class="text-block-17">${esc(s.tags.join(' | '))}</div></div><img alt="" src="${s.logo}" class="image-17"></div><div style="background-image:url(&quot;${s.bg}&quot;)" class="div-block-49"></div></div></a>${s.cta ? `<div class="div-block-48"><img src="${site.fallbackThumb}" alt="" class="image-32"><div class="text-block-16">Want your <strong>Conquest Reforged</strong> server featured? <br>Contact the <a href="/team">team </a>to get it added!</div></div>` : ''}</div>`;
  };
  const page = (active, list) => wfPage(`<div class="div-block-8 w-clearfix"><div class="div-block-64"><h1 class="heading"><strong class="bold-text-2">Servers</strong></h1></div><div class="div-block-13"></div><aside class="collection-list-wrapper-6 w-dyn-list"><div role="list" class="collection-list-4 w-dyn-items"><div role="listitem" class="collection-item-6 w-dyn-item"><a href="/serverslist/servers" class="button-3 xxx w-button${active === 'all' ? ' w--current' : ''}">All Servers</a></div>${cats.map((c) => `<div role="listitem" class="collection-item-6 w-dyn-item"><a href="/server-categories/${c.slug}" class="button-3 w-button${active === c.slug ? ' w--current' : ''}">${esc(c.label)}</a></div>`).join('')}</div></aside><div class="collection-list-wrapper-2 w-dyn-list"><div role="list" class="collection-list w-dyn-items w-row">${list.map(card).join('')}</div></div></div>`);
  emit('/serverslist/servers', layout({ title: 'Servers', description: 'Bored of single player? Check out these awesome servers and share your creativity and fun with the rest of our fantastic community!', urlPath: '/serverslist/servers', body: page('all', items) }));
  for (const c of cats) {
    const list = items.filter((s) => s.tags.some((t) => t.toLowerCase() === c.label.toLowerCase()));
    emit(`/server-categories/${c.slug}`, layout({ title: c.label, description: `Conquest Reforged servers: ${c.label}`, urlPath: `/server-categories/${c.slug}`, body: page(c.slug, list) }));
  }
  for (const s of items) {
    if (!exists('content', 'servers', s.slug + '.md')) continue;
    const { body } = parseDoc(readText('content', 'servers', s.slug + '.md'));
    const others = items.filter((o) => o.slug !== s.slug).slice(0, 4);
    const soc = (href, img) => href ? `<a href="${esc(href)}" class="link-block-18 slinks w-inline-block"><img src="${img}" alt="" class="image-66"></a>` : '';
    const inner = `<div class="div-block-8 w-clearfix"><div class="div-block-10 w-clearfix"><div class="div-block-51"><h1 class="heading servers">${esc(s.name)}</h1><div class="div-block-28 w-clearfix"><h1 class="heading ipx">IP:</h1><h1 class="heading ip link">${esc(s.ip || '')}</h1></div></div><div class="div-block-13"></div><div class="div-block-23"><div style="background-image:url(&quot;${s.bg}&quot;)" class="div-block-82"></div><div class="div-block-84 w-clearfix"><div class="div-block-32"><img alt="" src="${s.logo}" class="serverlogo"></div></div></div><div class="div-block-28"></div><div class="div-block-157 w-clearfix"><div class="rich-text-block-5 w-richtext">${body}</div></div>${s.site ? `<a href="${esc(s.site)}" class="link link-2 button-11 w-button">${esc(s.siteLabel || s.site)}</a>` : ''}<div class="div-block-52 w-clearfix">${soc(s.discord, ic.discord)}${soc(s.twitter, ic.twitter)}${s.extra ? `<div class="rich-text-block-9 slinks w-richtext">${s.extra}</div>` : ''}<a href="#" class="button-4 w-button">${esc(s.tags.join(' | '))}</a></div><div class="text-block-18">Random Servers</div><div class="collection-list-wrapper-3 w-dyn-list"><div role="list" class="collection-list-5 w-dyn-items w-row">${others.map((o) => `<div role="listitem" class="collection-item-3 w-dyn-item w-col w-col-3"><a href="/servers/${o.slug}" class="link-block-8 w-inline-block"><div class="div-block-35"><div style="background-image:url(&quot;${o.bg}&quot;)" class="div-block-36"></div></div><div class="text-block-12">${esc(o.name)}</div></a></div>`).join('')}</div></div></div></div>`;
    emit(`/servers/${s.slug}`, layout({ title: s.name, description: `${s.name}, a server using Conquest Reforged`, urlPath: `/servers/${s.slug}`, ogImage: s.logo, body: wfPage(inner) }));
  }
}

// ---------- video creators ----------
function buildYoutubers() {
  const items = readJSON('data', 'youtubers.json');
  const ic = site.wfIcons;
  const player = (c, cls, pad) => {
    const e = c.embed;
    if (!e) return '';
    const yt = (src, w, h) => `<div style="padding-top:${pad}%" class="${cls} w-video w-embed"><iframe class="embedly-embed" src="${src}" width="${w}" height="${h}" scrolling="no" title="${esc(c.name)}" frameborder="0" allow="autoplay; fullscreen" allowfullscreen="true" loading="lazy"></iframe></div>`;
    // Twitch only embeds on the domain named in `parent`, so the page fills it in from its own address
    if (e.type === 'twitch') return `<div style="padding-top:56.612903225806456%" class="${cls} w-video w-embed"><iframe class="embedly-embed" data-twitch="${esc(e.id)}" width="620" height="351" scrolling="no" title="Twitch.tv embed" frameborder="0" allow="autoplay; fullscreen" allowfullscreen="true"></iframe></div>`;
    return e.type === 'youtube-list' ? yt(`https://www.youtube-nocookie.com/embed/videoseries?list=${esc(e.id)}`, 854, 480) : yt(`https://www.youtube-nocookie.com/embed/${esc(e.id)}`, 854, 480);
  };
  const TWITCH = `<script>document.querySelectorAll('iframe[data-twitch]').forEach(function(f){f.src='https://player.twitch.tv/?channel='+f.dataset.twitch+'&muted=true&autoplay=false&parent='+location.hostname})</script>`;
  const padOf = (c) => (c.embed && c.embed.type === 'twitch' ? '56.612903225806456' : '56.20608899297424');
  const featured = items.filter((c) => c.featured).sort((a, b) => a.featured - b.featured);
  const feat = (c) => `<div role="listitem" class="collection-item-8 w-dyn-item w-col w-col-6"><div class="div-block-101"><a href="${esc(c.yt || '#')}" target="_blank" class="link-block-13 w-inline-block w-clearfix"><p class="paragraph-6">${esc(c.name)}</p></a>${c.tw ? `<a href="${esc(c.tw)}" target="_blank" class="streamers w-inline-block"><img src="${ic.twitch}" width="25" alt="" class="image-50"></a>` : ''}</div>${player(c, 'video-3', padOf(c))}</div>`;
  const row = (c) => `<div role="listitem" class="collection-item-7 w-dyn-item"><a href="/youtube-channels/${c.slug}" class="link-block-12 w-inline-block"><div class="div-block-99 w-clearfix"><p class="paragraph-6">${esc(c.name)}</p></div><div class="div-block-96"><div class="div-block-98"><p class="paragraph-5">Content:</p><p class="paragraph-7">${esc(c.content)}</p></div><div class="div-block-97"><p class="paragraph-5">Language:</p><p class="paragraph-7">${esc(c.lang)}</p></div></div></a>${c.yt ? `<a href="${esc(c.yt)}" target="_blank" class="tubers w-inline-block"><img src="${ic.youtube}" width="25" alt=""></a>` : ''}${c.tw ? `<a href="${esc(c.tw)}" target="_blank" class="streamers w-inline-block"><img src="${ic.twitch}" width="25" alt=""></a>` : ''}</div>`;
  const inner = `<div class="div-block-8 w-clearfix"><h1 class="heading">Video Creators</h1><div class="div-block-13"></div><h1 class="heading-12">Featured</h1><div class="div-block-100"><div class="collection-list-wrapper-8 w-dyn-list"><div role="list" class="collection-list-7 w-dyn-items w-row">${featured.map(feat).join('')}</div></div></div><div class="div-block-13"></div><div class="collection-list-wrapper-7 w-dyn-list"><div role="list" class="collection-list-6 w-dyn-items">${items.map((c) => row(c)).join('')}</div></div></div>${TWITCH}`;
  emit('/serverslist/youtube-channels', layout({ title: 'Content Creators', description: 'Find content creators who use Conquest Reforged here!', urlPath: '/serverslist/youtube-channels', body: wfPage(inner) }));
  for (const c of items) {
    if (!c.slug) continue;
    const yt = c.yt ? `<p class="paragraph-13"> You can find out more about their Videos on </p><a href="${esc(c.yt)}" class="w-inline-block"><p class="paragraph-13">Youtube${c.tw ? '' : '.'}</p></a>` : '';
    const tw = c.tw ? `<p class="paragraph-13">${c.yt ? ' and on their Streams on ' : ' You can find out more about their Streams on '}</p><a href="${esc(c.tw)}" class="w-inline-block"><p class="paragraph-13">Twitch.</p></a>` : '';
    const status = c.status ? `<p class="paragraph-13">${esc(c.status).replace(/^The Creator is (\w+)/, 'The Creator is <strong>$1 </strong>')}</p>` : '';
    const body = `<div class="div-block-8 w-clearfix"><div class="div-block-10 w-clearfix"><div class="div-block-86-copy"><h1 class="heading-copy">Meet</h1><a href="${esc(c.yt || c.tw || '#')}" class="link-block-20-copy w-inline-block"><h1 class="heading-copy">${esc(c.name)}</h1></a></div><div class="div-block-13">${player(c, 'video-4', padOf(c))}<div class="div-block-163 w-clearfix"><div class="div-block-40"><p class="paragraph-12">${esc(c.name)}</p><p class="paragraph-13">makes Content using Conquest in</p><p class="paragraph-12">${esc(c.lang)}</p><p class="paragraph-13-copy">.</p>${yt}${tw}${status}<p class="paragraph-13-copy">Hope you guys find some good entertainment over there and support the creators whatever way you can if you enjoy what they do.</p></div></div></div></div></div>${TWITCH}`;
    emit(`/youtube-channels/${c.slug}`, layout({ title: c.name, description: `${c.name} makes content using Conquest Reforged`, urlPath: `/youtube-channels/${c.slug}`, body: wfPage(body) }));
  }
}

// ---------- guides ----------
function buildGuides() {
  const items = readJSON('data', 'guides.json');
  const gcats = site.guideCategories;
  const icon = (c, link) => `<a title="${esc(c.title)}" href="${link}" class="w-inline-block"><img src="${c.icon}" alt="${esc(c.title)}" class="guide-category-icons"></a>`;
  const card = (g) => `<div role="listitem" class="collection-item-14 w-dyn-item w-col w-col-6"><div class="div-block-181"><div class="div-block-177"><img src="${g.image || site.fallbackThumb}" alt="" class="image-70"></div><div class="div-block-179"><div class="div-block-50-copy"><div class="div-block-195"><div class="text-block-50">${fmtDate(g.date)}</div></div><div class="div-block-197"><div class="text-block-52">${esc(g.title)}</div><div class="div-block-198"><div class="text-block-37">by</div><div class="text-block-38">${esc(g.author)}</div></div></div></div></div></div><a href="/guides/${g.slug}" class="link-block-22 w-inline-block"></a><div class="div-block-194">${gcats.filter((c) => c.slug === g.cat).map((c) => icon(c, `/guides/${g.slug}`)).join('')}</div></div>`;
  const tabs = (a) => catTabs({ all: '/guides', prefix: '/guide-categories' }, gcats, a, 'All Categories');
  const small = (g) => `<div role="listitem" class="collection-item-2-copy w-dyn-item"><a href="/guides/${g.slug}" class="link-block-21 w-inline-block"><div class="div-block-30"><div class="div-block-31"><div class="div-block-50-copy-copy"><div class="div-block-183"><h1 class="heading-5-copy name">${esc(g.title)}</h1><div class="text-block-37-copy"> by</div><div class="text-block-38-copy">${esc(g.author)}</div></div></div></div><div title="submit" style="background-image:url(&quot;${g.image || site.fallbackThumb}&quot;)" class="div-block-49-copy-copy"></div><div class="text-block-40-copy">${fmtDate(g.date)}</div></div></a><div class="guidecastegories_small">${gcats.filter((c) => c.slug === g.cat).map((c) => `<a title="${esc(c.title)}" href="/guides/${g.slug}" class="w-inline-block"><img src="${c.icon}" alt="${esc(c.title)}" class="guide-category-icons-small"></a>`).join('')}</div><div class="div-block-48-showcase"><img src="${site.fallbackThumb}" alt="" class="image-32"><div class="text-block-16">Want a chance to be featured? Tweet us your build with <a href="https://twitter.com/hashtag/weareconquest?src=hashtag_click" target="_blank">#WeAreConquest</a> or join our <a href="https://discord.gg/ZagrZvn" target="_blank">Discord</a>.</div></div></div>`;
  const byDate = (list) => list.map((g, i) => [g, i]).sort((a, b) => b[0].date.localeCompare(a[0].date) || a[1] - b[1]).map((x) => x[0]);
  const smallList = (list) => list.length ? `<div class="div-block-182"><div class="collection-list-wrapper-2 w-dyn-list"><div role="list" class="collection-list w-dyn-items">${byDate(list).map(small).join('')}</div></div></div>` : `<div class="div-block-182"><div class="collection-list-wrapper-2 w-dyn-list"><div class="w-dyn-empty"><div>No items found.</div></div></div></div>`;
  const listPage = (urlPath, title, active, list, big) => emit(urlPath, layout({ title, description: 'These guides aim to make your experience with the mod more streamlined and enjoyable.', urlPath, body: wfPage(`<div class="div-block-8 w-clearfix">${wfHead('Official Guides')}${tabs(active)}<div class="div-block-13"></div>${big ? `<div class="collection-list-wrapper-14 w-dyn-list"><div role="list" class="collection-list-12 w-dyn-items w-row">${list.slice(0, 4).map(card).join('')}</div></div>` : ''}${smallList(list)}</div>`) }));
  listPage('/guides', 'Guides', 'all', items, true);
  for (const c of gcats) listPage(`/guide-categories/${c.slug}`, c.label, c.slug, items.filter((g) => g.cat === c.slug), false);
  for (const g of items) {
    if (!exists('content', 'guides', g.slug + '.md')) { warnings.push(`guide "${g.slug}" has no src/content/guides/${g.slug}.md yet`); continue; }
    const { body } = parseDoc(readText('content', 'guides', g.slug + '.md'));
    const other = items.filter((x) => x.slug !== g.slug && exists('content', 'guides', x.slug + '.md'));
    const inner = `<div class="div-block-8 w-clearfix"><div class="div-block-64"><h1 class="heading">${esc(g.title)}</h1></div><div class="div-block-13"></div><div class="rich-text-block-13-copy w-richtext">${rich(md(body))}</div><div class="div-block-13-copy"></div><div class="collection-list-wrapper-20 w-dyn-list"><div role="list" class="collection-list-18 w-dyn-items w-dyn-hide"></div><div class="empty-state-2 w-dyn-empty"><div>No items found.</div></div></div><div class="div-block-13"></div><div class="text-block-51"><strong>Other Guides:</strong></div><div class="collection-list-wrapper-14-copy w-dyn-list"><div role="list" class="collection-list-12 w-dyn-items w-row">${other.map((o) => `<div role="listitem" class="collection-item-14-copy w-dyn-item w-col w-col-6"><a href="/guides/${o.slug}" class="w-inline-block"><div class="div-block-182"><img src="${o.image || site.fallbackThumb}" alt="" class="image-77"></div><div class="div-block-196"><div>${esc(o.title)}</div></div></a></div>`).join('')}</div></div></div>`;
    emit(`/guides/${g.slug}`, layout({ title: g.title, description: `Conquest Reforged guide: ${g.title}`, urlPath: `/guides/${g.slug}`, ogImage: g.image, body: wfPage(inner) }));
  }
}

// ---------- search ----------
// Client-side search: a JSON index of every generated page + a /search page that filters it.
function buildSearch() {
  const docs = [];
  for (const u of new Set(generated)) {
    if (u.endsWith('.html') || u === '/search') continue;
    const file = path.join(DIST, u === '/' ? 'index.html' : path.join(u.slice(1), 'index.html'));
    if (!fs.existsSync(file)) continue;
    const html = fs.readFileSync(file, 'utf8');
    const main = (html.match(/<main class="page(?: [^"]*)?">([\s\S]*?)<\/main>/) || html.match(/<div class="wfs wfs-page">([\s\S]*?)<footer/) || [])[1];
    if (!main) continue;
    const title = stripTags((html.match(/<title>([^<]*)<\/title>/) || [])[1] || u).replace(/ \| Conquest Reforged$/, '');
    docs.push({ u, t: title, x: stripTags(main.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 4000) });
  }
  emitRaw('search-index.json', JSON.stringify(docs));
  const script = `<script>
(function(){
var P=new URLSearchParams(location.search),q=(P.get('query')||P.get('q')||'').trim(),box=document.getElementById('search'),out=document.querySelector('.search-result-items');
box.value=q;if(!q){return}
var terms=q.toLowerCase().split(/\\s+/).filter(Boolean);
function esc(s){var d=document.createElement('div');d.textContent=s;return d.innerHTML}
fetch('/search-index.json').then(function(r){return r.json()}).then(function(docs){
 var hits=docs.map(function(d){var t=d.t.toLowerCase(),x=d.x.toLowerCase(),s=0;
  for(var i=0;i<terms.length;i++){var a=t.split(terms[i]).length-1,b=x.split(terms[i]).length-1;if(!a&&!b){s=0;break}s+=a*5+b}
  return {d:d,s:s}}).filter(function(h){return h.s>0}).sort(function(a,b){return b.s-a.s}).slice(0,30);
 if(!hits.length){out.innerHTML='<p>No results for <b>'+esc(q)+'</b>.</p>';return}
 out.innerHTML=hits.map(function(h){var x=h.d.x,i=x.toLowerCase().indexOf(terms[0]),st=Math.max(0,i-60),sn=x.slice(st,st+180);
  return '<div class="search-result-item"><div style="background-image:url(&quot;${site.logo}&quot;)" class="div-block-161"></div><div class="div-block-162"><a href="'+h.d.u+'" class="link-9">'+esc(h.d.t)+'</a><div class="text-block-33">www.conquestreforged.com'+h.d.u+'</div><p class="paragraph-11"><span>'+esc((st>0?'… ':'')+sn)+'</span><span>…</span></p></div></div>'}).join('');
});
})();
</script>`;
  const inner = `<div class="div-block-8"><div class="container-2 w-container"><h1>Search results</h1><form action="/search" class="search-3 w-form"><input class="search-input-3 w-input" autofocus="true" maxlength="256" name="query" placeholder="Search…" type="search" id="search"><input type="submit" class="search-button-3 w-button" value=""></form><div class="search-result-wrapper"><div class="search-result-items"></div></div></div></div>${script}`;
  emit('/search', layout({ title: 'Search', description: 'Search the Conquest Reforged site', urlPath: '/search', body: wfPage(inner) }));
}

// ---------- team / contact ----------
function buildTeam() {
  const team = readJSON('data', 'team.json');
  const ic = site.wfIcons;
  const member = (m) => {
    const links = `${m.twitter ? `<a href="${esc(m.twitter)}" target="_blank" class="link-block-6 w-inline-block w-clearfix"><img src="${ic.twitterBtn}" alt="twitter" class="image-27"></a>` : ''}${m.twitch ? `<a href="${esc(m.twitch)}" target="_blank" class="link-block-7 w-inline-block w-clearfix"><img src="${ic.twitch}" alt="" class="image-28"></a>` : ''}${m.pmc ? `<a href="${esc(m.pmc)}" target="_blank" class="button-5 w-button">PMC</a>` : ''}`;
    return `<div role="listitem" class="collection-item-5 w-clearfix w-dyn-item"><div class="div-block-39"><div class="div-block-176 w-clearfix"><img width="150" height="150" alt="${esc(m.name)}" src="${m.avatar}" class="image-26"></div></div><div class="div-block-89"><div class="div-block-88"><h1 class="heading-6">${esc(m.name)}</h1></div><div class="div-block-42"><div class="div-block-53"><div class="text-block-19">Discord ID:</div><p class="paragraph-4">${esc(m.discord)}</p></div><div class="div-block-85"><div class="text-block-13">${esc(m.role)}</div></div><div class="rich-text-block-6 w-richtext"><p>${esc(m.quote)}</p></div></div></div><div class="div-block-41"><div class="div-block-87 w-clearfix">${links}</div></div></div>`;
  };
  const intro = `<p><strong>Technical support and answers to general inquiries</strong> can be found on our <a href="https://discord.gg/ZagrZvn"><strong>Discord server’s</strong></a> <strong>#support</strong> channel</p><p>For <strong>sharing your builds</strong> with us, you can tweet <strong>@ConReforged</strong> and use the  #<a href="https://twitter.com/hashtag/WeAreConquest?src=hash">WeAreConquest</a> <a href="https://twitter.com/hashtag/WeAreReforged?src=hash">#WeAreReforged</a><strong> </strong>hashtags. Our <a href="https://discord.gg/ZagrZvn"><strong>Discord server</strong></a> also has <strong>#promotion </strong>and <strong>#builds </strong>channels, which we check often.<br></p><p>For more <strong>private inquiries</strong>, send us an email at <a href="mailto:conquestreforged@gmail.com"><strong>conquestreforged@gmail.com</strong></a></p><p>‍</p>`;
  const inner = `<div class="div-block-8 w-clearfix"><div class="div-block-10 link w-clearfix"><h1 class="heading"><strong class="bold-text-2">Contact</strong></h1><div class="div-block-13"></div><div class="div-block-55"><div class="div-block-175 w-clearfix"><div class="rich-text-block-7 w-richtext">${intro}</div><div class="div-block-10-copy w-clearfix"><div class="div-block-86 w-clearfix"><h1 class="heading-copy"><strong class="bold-text-2">Meet the TEAM<br></strong></h1><div class="div-block-13"></div></div><div class="div-block-40"><div class="collection-list-wrapper-5 w-dyn-list"><div role="list" class="collection-list-3 w-dyn-items">${team.map((m) => member(m)).join('')}<div role="listitem" class="collection-item-5 w-clearfix w-dyn-item"><div class="div-block-41"><div class="div-block-87 w-clearfix"><a href="#" target="_blank" class="link-block-7 w-inline-block w-clearfix"></a></div></div><div class="div-block-48"><img src="${site.fallbackThumb}" alt="" class="image-32"><div class="text-block-16">Do you have programming experience and interest in the project? Helping hands are always welcome. Just contact us via <a href="/team">discord</a>.</div></div></div></div></div></div></div></div><div class="div-block-56 w-clearfix"><div class="html-embed-3 w-embed w-iframe"><iframe src="${esc(site.discordWidget)}" width="100%" height="65" allowtransparency="true" frameborder="0"></iframe></div><div class="div-block-13"></div><div class="html-embed-2 w-embed w-script"><a class="twitter-timeline" href="https://twitter.com/ConReforged?ref_src=twsrc%5Etfw" data-tweet-limit="6" data-chrome="nofooter transparent noborders">Tweets by ConReforged</a> </div></div></div></div></div><script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>`;
  emit('/team', layout({ title: 'The Conquest Reforged team', description: 'Meet our team of hardworking and chill individuals always open to making Conquest Reforged even better tomorrow.', urlPath: '/team', body: wfPage(inner) }));
}



// Reference sheets (armors, items, heads, sounds, ...): names marked with Webflow's fs-copyclip attributes copy
// their text to the clipboard on click, so players can paste them in game (Finsweet's script never came along).
const COPY_JS = `<style>[fs-copyclip-element=click]{cursor:copy}[fs-copyclip-element=click]:hover{text-decoration:underline}.cr-copied{position:fixed;z-index:100002;padding:4px 10px;font:600 13px/1.2 system-ui,sans-serif;color:#fff;background:#1d1d1d;border:1px solid #d6ff00;border-radius:4px;pointer-events:none;transform:translate(-50%,-100%);opacity:0;transition:opacity .15s}.cr-copied.on{opacity:1}</style><script>(function(){var tip,timer;function show(el,msg){if(!tip){tip=document.createElement('div');tip.className='cr-copied';tip.setAttribute('role','status');document.body.appendChild(tip)}var r=el.getBoundingClientRect();tip.textContent=msg;tip.style.left=(r.left+r.width/2)+'px';tip.style.top=(r.top-6)+'px';tip.classList.add('on');clearTimeout(timer);timer=setTimeout(function(){tip.classList.remove('on')},1300)}function copy(t){if(navigator.clipboard&&window.isSecureContext)return navigator.clipboard.writeText(t);return new Promise(function(ok,no){var a=document.createElement('textarea');a.value=t;a.style.cssText='position:fixed;opacity:0';document.body.appendChild(a);a.select();try{document.execCommand('copy')?ok():no()}catch(e){no(e)}a.remove()})}document.addEventListener('click',function(e){var el=e.target.closest&&e.target.closest('[fs-copyclip-element=click]');if(!el)return;e.preventDefault();var src=el.querySelector('[fs-copyclip-element^=copy-]');var t=(el.getAttribute('fs-copyclip-text')||(src||el).textContent).replace(/\\s+/g,' ').trim();if(!t)return;copy(t).then(function(){show(el,'Copied: '+t)},function(){show(el,'Press Ctrl+C to copy')})});document.querySelectorAll('[fs-copyclip-element=click]').forEach(function(el){el.title='Click to copy'})})();</script>`;

// Before/after sliders (info + bedrock pages): the divider follows the cursor anywhere on the page
const BA_JS = `<script>(function(){document.querySelectorAll('[data-cr-ba]').forEach(function(box){var q=function(s){return box.querySelector(s)},ai=q('.after-img-div-inner'),ao=q('.after-img-div-outer'),bi=q('.before-img-div-inner'),bf=q('.before-img-div');var p=.5,t=.5,run=0;function set(){ai.style.transform='translate3d('+(-100*p)+'%,0,0)';ao.style.transform='translate3d('+(100*p)+'%,0,0)';bi.style.transform='translate3d('+(100*(1-p))+'%,0,0)';bf.style.transform='translate3d('+(-100*(1-p))+'%,0,0)'}function tick(){p+=(t-p)*.18;if(Math.abs(t-p)<.001){p=t;run=0}else requestAnimationFrame(tick);set()}set();addEventListener('pointermove',function(e){var r=box.getBoundingClientRect();if(!r.width)return;t=Math.min(1,Math.max(0,(e.clientX-r.left)/r.width));if(!run){run=1;requestAnimationFrame(tick)}})})})();</script>`;
const baSwap = (html) => html.replace(/<div data-w-id="[^"]+" class="div-block-170">/g, '<div data-cr-ba class="div-block-170">');

// /conquest-bedrock: the stretch from "Introducing the double-slab extravaganza" to the gradient paragraph is
// rebuilt: overlay pack download (site.json bedrockOverlay), double slab showcase and gradient showcase.
// Textures + data come from the resource pack via fetch-bedrock-textures.mjs; styles/script in src/bedrock/.
const BEDROCK_REGION = /<h2 id="w-node-[^"]*">Introducing the double-slab extravaganza<\/h2>[\s\S]*?making your build even more immersive\.<br\/><\/p>/;
let bxAssets = null;
function bedrockPage(body) {
  if (!BEDROCK_REGION.test(body) || !exists('data', 'bedrock-showcase.json') || !exists('bedrock', 'bedrock.css')) return body;
  if (!bxAssets) {
    const css = readText('bedrock', 'bedrock.css'), js = readText('bedrock', 'bedrock.js');
    const h = (s) => crypto.createHash('md5').update(s).digest('hex').slice(0, 8);
    emitRaw('assets/bedrock/bedrock.css', css);
    emitRaw('assets/bedrock/bedrock.js', js);
    bxAssets = { css: `/assets/bedrock/bedrock.css?v=${h(css)}`, js: `/assets/bedrock/bedrock.js?v=${h(js)}` };
  }
  const data = readJSON('data', 'bedrock-showcase.json');
  const bg = (src) => `style="background-image:url(${src})"`;
  const toggle = (n, initial, what) => n > initial
    ? `<div class="sx-more"><button type="button" class="bx-btn" aria-expanded="false" data-more="Show all ${n} ${what}" data-less="Show fewer"><span>Show all ${n} ${what}</span><i></i></button></div>` : '';
  // preview: cards after the first `initial` are hidden while collapsed, the next row shows faded ("peek");
  // p3 = third peek card, only shown where the grid has 3 columns
  const cardClass = (i, initial, peek) => `sx-card${i >= initial ? ' x' : ''}${i >= initial && i < initial + peek ? ' p' : ''}${peek === 3 && i === initial + 2 ? ' p3' : ''}`;

  // double slabs: slab in the card, the double slab drops in underneath on hover. Pictures are pre-rendered by
  // fetch-bedrock-textures.mjs: one strip per card, [slab, double slab frame 1, frame 2, ...]. A double slab with
  // random textures lists its frames in data-f; bedrock.js fades between them every 2 seconds (the inner <b> is
  // the layer the next frame fades in on).
  const at = (i, cells) => (cells > 1 ? `${+((i / (cells - 1)) * 100).toFixed(3)}% 0` : '0 0');
  const pic = (im, i, frames) => `<span class="sx-shadow"></span><span class="pic" style="--w:${im.w}px;--h:${im.h}px;background-image:url(${im.src});background-size:${im.cells * 100}% 100%;background-position:${at(i, im.cells)}"${frames.length > 1 ? ` data-f="${frames.join('|')}"><b></b></span>` : '></span>'}`;
  const DS_INITIAL = 6;
  const dsCards = data.doubleSlabs.map((d, i) => `<li class="${cardClass(i, DS_INITIAL, 3)}" tabindex="0" aria-label="${esc(`${d.name}: slab and double slab${d.desc ? ` (${d.desc})` : ''}`)}">`
    + `<span class="sx-frame"><span class="sx-name">${esc(d.name)}</span>`
    + `<span class="sx-stage ds-double">${pic(d.img, 1, Array.from({ length: d.img.cells - 1 }, (_, f) => at(f + 1, d.img.cells)))}</span>`
    + `<span class="sx-stage ds-slab">${pic(d.img, 0, [])}</span>`
    + `<span class="sx-tag ds-tag-slab">Slab</span><span class="ds-split"></span>`
    + `<span class="ds-text sx-on"><span class="sx-tag">Double slab</span>${d.desc ? `<span class="sx-desc">${esc(d.desc)}</span>` : ''}</span>`
    + `</span></li>`).join('');

  // gradients: walls pre-rendered by fetch-bedrock-textures.mjs (layout rules described there)
  const GR_INITIAL = 4;
  const grCards = data.gradients.map((g, i) => `<li class="${cardClass(i, GR_INITIAL, 2)}" tabindex="0" aria-label="${esc(`${g.name} gradient: ${g.desc}`)}">`
    + `<span class="sx-frame">${g.verified ? '' : '<span class="gr-test" title="Suggestion, not checked in game yet">Test</span>'}<span class="sx-name">${esc(g.name)}</span>`
    + `<span class="sx-stage gr-stage"><span class="sx-shadow"></span><img class="pic" src="${g.img.src}" alt="" width="${g.img.w}" height="${g.img.h}" loading="lazy" style="--w:${g.img.w}px;--h:${g.img.h}px"></span>`
    + `<span class="gr-info sx-on"><span class="sx-tag">Bottom to top</span><span class="gr-steps">${g.steps.map((s) => `<i ${bg(s.icon)} data-name="${esc(s.name)}" aria-label="${esc(s.name)}"></i>`).join('<b></b>')}</span><span class="sx-desc">${esc(g.desc)}</span></span>`
    + `</span></li>`).join('');

  // overlay pack download (temporary, until the Marketplace release). released: true shows a notice that the
  // official update is out and the overlay is no longer needed; enabled: false hides the whole section.
  const o = site.bedrockOverlay || {};
  let download = '';
  if (o.enabled) {
    const file = o.file && path.join(SRC, o.file);
    const have = file && fs.existsSync(file);
    if (have) emitRaw(o.file.slice(1), fs.readFileSync(file));
    else warnings.push(`bedrock overlay pack ${o.file} not in src/ yet (download button disabled)`);
    const meta = [o.version && `Version ${o.version}`, o.minecraft && `Minecraft ${o.minecraft}`, have && `${(fs.statSync(file).size / 1048576).toFixed(1)} MB`].filter(Boolean).join(' · ');
    const btn = have ? `<a class="bx-btn${o.released ? ' bx-btn-ghost' : ''}" href="${o.file}" download>Download .${path.extname(o.file).slice(1)}</a>` : `<a class="bx-btn" aria-disabled="true">Download coming soon</a>`;
    download = `<section class="bx-sec bx-dl" id="overlay-pack"><div class="bx-dl-card"><span class="bx-ribbon${o.released ? ' bx-ribbon-out' : ''}">${o.released ? 'Update is out' : 'Temporary download'}</span>`
      + `<img src="/assets/bedrock/pack_icon.png" alt="" width="132" height="132">`
      + `<div><h3>${esc(o.title || 'Overlay pack')}</h3>${o.released && o.releasedNote ? `<p class="bx-dl-notice"><b>${esc(o.releasedTitle || 'The update is out')}</b> ${esc(o.releasedNote)}</p>` : ''}${o.released ? '' : `<p>${esc(o.note || '')}</p>`}`
      + `<div class="bx-dl-row">${btn}${meta ? `<span class="bx-meta">${esc(meta)}</span>` : ''}</div>`
      + `<details class="bx-install"><summary>How to install</summary><div class="bx-install-body">`
      + `<p>You need Conquest_ from the Minecraft Marketplace; this pack only adds to it. Wherever you install it, it has to sit <b>above</b> Conquest_ in your active packs.</p>`
      + `<h4>Windows PC</h4><ol><li>Double-click the downloaded <code>.mcpack</code> file. Minecraft opens and imports it.</li><li>Go to Settings → Global Resources, find the overlay under My Packs and press Activate.</li><li>Make sure it is listed above Conquest_ (use the arrows to move it).</li></ol>`
      + `<h4>Android</h4><ol><li>Open the downloaded file and choose Minecraft as the app to open it with.</li><li>Activate it in Settings → Global Resources, above Conquest_.</li></ol>`
      + `<h4>iPhone / iPad</h4><ol><li>The download lands in the Files app under Downloads.</li><li>Tap and hold the file, choose Share, then pick Minecraft.</li><li>Activate it in Settings → Global Resources, above Conquest_.</li></ol>`
      + `<h4>Xbox, PlayStation, Nintendo Switch</h4><p>Consoles can't import pack files, only Marketplace content. Until the update is in the store you can join a world or Realm hosted by a friend on PC or mobile that has the overlay added to its resource packs, or wait for the store release, which arrives with Conquest_ automatically.</p>`
      + `<h4>After the official release</h4><p>Remove the overlay again (Settings → Storage → Resource Packs), so it doesn't cover newer textures from the store version.</p>`
      + `<h4>Trouble?</h4><ul><li>Import failed: check the file still ends in <code>.mcpack</code>; some browsers add <code>.zip</code>.</li><li>Nothing changed: the overlay must be above Conquest_, and your game must be ${esc(o.minecraft || '1.26.50+')}.</li></ul>`
      + `</div></details>`
      + `</div></div></section>`;
  }

  const section = (title, lead, hint, cls, cards, n, initial, what) => `<section class="bx-sec"><h2>${title}</h2><p class="bx-lead">${lead}</p><p class="bx-hint">${hint}</p>`
    + `<div class="sx ${cls} collapsed" data-sx data-initial="${initial}"><ul class="sx-grid">${cards}</ul>${toggle(n, initial, what)}</div></section>`;
  const html = `<link rel="stylesheet" href="${bxAssets.css}">${download}`
    + section('Introducing the double-slab extravaganza',
      'Alongside the normal block textures Minecraft provides, Conquest adds a bunch of extra textures you get by placing double slabs of certain blocks, plus a dirt texture for the petrified oak slab for smoother walking on your forest paths. More options for those extra details in your builds.',
      '<b>Hover</b> a slab to see what it turns into as a double slab', 'sx-ds', dsCards, data.doubleSlabs.length, DS_INITIAL, 'double slabs')
    + section('Natural gradients',
      'Thanks to our years of experience with a very creative building community, Conquest offers great ways to add natural looking gradients to your builds. Use them for weathering, moss or other effects to make your build even more immersive.',
      '<b>Hover</b> a wall to see the blocks it is made of, and a block to see its name', 'sx-gr', grCards, data.gradients.length, GR_INITIAL, 'gradients')
    + `<script src="${bxAssets.js}" defer></script>`;
  // ---- the rest of the page in the same style: hero, about, feature cards, before/after, roadmap ----
  const MARKETPLACE = 'https://www.minecraft.net/en-us/marketplace/pdp?id=dab46648-9fa3-4d2b-8570-139c451c9d49';
  const tile = (src) => `<i class="bx-tile" ${bg(src)}></i>`;
  const features = [
    ['stonebrick.png', 'Connected textures', 'The connected textures of the original, recreated as random textures.'],
    ['cobblestone_double_slab_top.png', 'More textures', 'More than the average Bedrock pack: Conquest uses double slabs, the petrified slab and the technical blocks to widen the selection of blocks you can build with.'],
    ['planks_oak_double_slab.png', 'Detailed Conquest UI', 'Bedrock’s in-game UI reworked to carry the immersive, detailed UI of the original, plus a little more.'],
    ['sun.png', 'Custom skybox', 'A subtle but crucial detail the original gets through Optifine, reworked to run natively on Bedrock.'],
    ['tuff_bricks.png', 'Made by builders, for builders', 'A selection of textures put together for techniques experienced builders rely on, such as gradienting.'],
  ].map(([icon, t, d]) => `<li class="bx-feat">${tile(`/assets/bedrock/${icon}`)}<h3>${t}</h3><p>${d}</p></li>`).join('')
    + `<li class="bx-feat bx-feat-cta">${tile('/assets/bedrock/pack_icon.png')}<h3>Block catalog</h3><p>See every block before you decide if Conquest is for you.</p><a class="bx-btn bx-btn-sm" href="/catalog">Open the catalog</a></li>`;
  const intro = `<section class="bx-sec bx-hero"><div class="bx-hero-logo"><img src="/assets/64b03b7eef60996503cc3bb0_bedrock_logo.webp" alt="Conquest_ Bedrock Edition" width="300" height="300"></div>`
    + `<div class="bx-hero-text"><span class="bx-kicker">Bedrock Edition</span><h1>Welcome to your Conquest_</h1>`
    + `<p>The original Conquest_ resource pack, ported to Bedrock and available on the Minecraft Marketplace.</p>`
    + `<div class="bx-dl-row"><a class="bx-btn" href="${MARKETPLACE}" target="_blank" rel="noopener">To the Marketplace</a>${o.enabled ? '<a class="bx-btn bx-btn-ghost" href="#overlay-pack">1.26 update overlay</a>' : ''}</div>${o.enabled && o.released && o.releasedNote ? `<p class="bx-dl-notice bx-hero-notice"><b>${esc(o.releasedTitle || 'The update is out')}</b> ${esc(o.heroNote || o.releasedNote)} <a href="#overlay-pack">More about the overlay</a></p>` : ''}</div></section>`
    + `<section class="bx-sec"><h2>What is Conquest – Bedrock Edition?</h2><p class="bx-lead bx-lead-wide">This is the official Bedrock port of the original Conquest resource pack, available on the Minecraft Marketplace. For those unfamiliar with Minecraft’s Bedrock edition, it runs on another engine that benefits from much better performance, higher render distances and easy multiplayer with cross-play on various platforms, such as Xbox, mobile, PlayStation, Switch and of course Windows. This version of Conquest has been carefully made to preserve the original’s high detail and atmosphere. Much work has gone into recreating the features critical to the Conquest experience as well as possible, such as connected textures, the UI and the custom skybox.</p></section>`
    + `<section class="bx-sec"><h2>What does it have to offer?</h2><ul class="bx-feats">${features}</ul></section>`;
  const lookOpen = `<section class="bx-sec bx-look"><h2>Default or Conquest</h2><p class="bx-lead">Drag across the picture to compare. We also invested a lot of time into customizing the GUI of the game to fit the Conquest aesthetic, for the complete experience.</p><div class="bx-media">`;
  const roadmap = `<section class="bx-sec bx-road"><h2>This is only the beginning!</h2><p class="bx-lead">We have plans for future updates to the pack, to give you the best tools to build the world of your dreams. Potential updates include, but are not limited to:</p>`
    + `<ol class="bx-steps-cards"><li><b>Latest versions</b>Releases for the latest Minecraft versions</li><li><b>Mobs</b>Custom mob models and animations</li><li><b>Custom models</b>Not supported by resource packs for technical reasons yet, but we keep an eye out for updates that could make them possible</li></ol>`
    + `<div class="bx-cta"><p>To stay up to date with what we add next, or if you have questions about the pack, join us on Discord.</p><a class="bx-btn" href="https://discord.gg/ZagrZvn" target="_blank" rel="noopener">Join the Discord</a></div></section>`;
  // Armoury: the Conquest pack's own armour and trim textures, drawn in the browser (bedrock.js). Data from
  // src/data/bedrock-armoury.json (fetch-bedrock-textures.mjs); the script loads it as /assets/bedrock/armoury.json
  // when the section comes near the screen.
  const armoury = (() => {
    if (!exists('data', 'bedrock-armoury.json')) return '';
    const A = readJSON('data', 'bedrock-armoury.json');
    if (!A.pieces || !A.pieces.length) return '';
    emitRaw('assets/bedrock/armoury.json', JSON.stringify(A));
    const slotLabel = { helmet: 'Helmets', chestplate: 'Chestplates', leggings: 'Leggings', boots: 'Boots' };
    const pieces = [...new Set(A.pieces.map((p) => p.slot))].map((slot) => `<div class="arm-slot"><span>${slotLabel[slot] || slot}</span><div>${A.pieces.filter((p) => p.slot === slot).map((p) => `<button type="button" data-piece="${p.id}" title="${esc(p.name)}" aria-label="${esc(p.name)}"><canvas width="96" height="96"></canvas></button>`).join('')}</div></div>`).join('');
    const trims = `<button type="button" data-trim="">None</button>` + A.patterns.map((t) => `<button type="button" data-trim="${t}">${esc(t[0].toUpperCase() + t.slice(1))}</button>`).join('');
    const mats = A.materials.map((m) => `<button type="button" data-mat="${m.id}" title="${esc(m.name)}" style="--c1:${m.palette[43]};--c2:${m.palette[27]}"><i></i><span>${esc(m.name)}</span></button>`).join('');
    return `<section class="bx-sec bx-armoury" id="armoury"><h2>The Armoury</h2>`
      + `<p class="bx-lead">Conquest dresses every armour piece in its own look, and the smithing table does more than recolour it: each trim adds its own design, tinted by the material you pick. Choose a piece, a trim and a material, and drag the statue to turn it.</p>`
      + `<div class="arm-grid" data-armoury="/assets/bedrock/armoury.json"><figure class="arm-stage"><canvas width="520" height="520" aria-label="Armour preview"></canvas><figcaption class="arm-caption"></figcaption>`
      + `<div class="arm-views" role="group" aria-label="View"><button type="button" class="on" data-view="front">Front</button><button type="button" data-view="back">Back</button></div></figure>`
      + `<div class="arm-controls"><h3>Armour</h3><div class="arm-pieces">${pieces}</div><h3>Trim pattern</h3><div class="arm-trims">${trims}</div><h3>Trim material</h3><div class="arm-mats">${mats}</div></div></div>`
      + `<div class="arm-grid arm-set"><figure class="arm-stage"><canvas width="520" height="520" aria-label="Full figure"></canvas><figcaption class="arm-caption"></figcaption></figure>`
      + `<div class="arm-controls"><h3>Full figure</h3><p class="arm-set-lead">The last piece you picked for each body part, each with the trim and material you chose for it. Pick a piece again to change its trim.</p><form class="arm-skin" novalidate><label for="arm-skin-name">Minecraft username</label><div class="arm-skin-row"><input id="arm-skin-name" type="text" maxlength="16" placeholder="e.g. Notch" autocomplete="off" autocapitalize="off" spellcheck="false"><button type="submit">Apply skin</button><button type="button" class="arm-skin-reset">Reset</button></div><p class="arm-skin-msg" role="status" aria-live="polite"></p><p class="arm-skin-note">Java Edition names only. The name is sent to playerdb.co and mc-heads.net to find the skin.</p></form><div class="arm-worn">${['helmet', 'chestplate', 'leggings', 'boots'].map((s) => `<div class="arm-wornrow" data-slot="${s}"><span>${{ helmet: 'Helmet', chestplate: 'Chestplate', leggings: 'Leggings', boots: 'Boots' }[s]}</span><b>Nothing<small></small></b><button type="button" aria-label="Clear ${slotLabel[s].toLowerCase()}">Clear</button></div>`).join('')}<button type="button" class="arm-worn-clear">Clear all</button></div></div></div></section>`;
  })();
  const swaps = [
    [/<h1 id="w-node-_200723a1[\s\S]*?(?=<div id="w-node-_438870b2)/, intro],
    [/<div id="w-node-a674d597-98a8-e9eb-3e08-8822c0ae7dbe-6607f461" class="div-block-34 w-clearfix">/, (m) => lookOpen + m],
    [/<p id="w-node-f9e95c0d[^>]*>[\s\S]*?<\/p>/, () => '</div></section>' + armoury],
    [/<h1 id="w-node-_672c4e65[\s\S]*?join us on <a href="https:\/\/discord\.gg\/ZagrZvn">Discord<\/a><\/p>/, roadmap],
  ];
  let out = body.replace(BEDROCK_REGION, html);
  for (const [re, rep] of swaps) {
    if (re.test(out)) out = out.replace(re, rep); else warnings.push(`bedrock page: section ${re.source.slice(0, 30)} not found, left as it was`);
  }
  return out.replace('<body class="body-6">', '<body class="body-6 bx-page">');
}

// Info, FAQ and Downloads: original Webflow content (with Webflow's slider / before-after scripts) inside our chrome
const CHROME_CLONES = ['info', 'faq', 'downloads'];
function buildChromeClones() {
  const dir = path.join(SRC, 'clone');
  const sf = path.join(dir, 'scripts.json');
  if (!fs.existsSync(sf)) return;
  const scripts = JSON.parse(fs.readFileSync(sf, 'utf8'));
  for (const slug of CHROME_CLONES) {
    if (slug === 'downloads' && exists('downloads', 'downloads.js')) continue; // built by buildDownloads()
    const f = path.join(dir, slug + '.body.html');
    if (!fs.existsSync(f)) continue;
    const meta = JSON.parse(fs.readFileSync(path.join(dir, slug + '.meta.json'), 'utf8'));
    let body = fs.readFileSync(f, 'utf8');
    const i = body.indexOf('<div class="content"'), j = body.indexOf('<div class="footer"');
    let region = body.slice(i, j).replace(/<script[\s\S]*?<\/script>/g, '');
    const tail = [...body.slice(j).matchAll(/<script[^>]*?(?:\ssrc="([^"]+)")?[^>]*>([\s\S]*?)<\/script>/g)]
      .filter((m) => !(m[1] && /twitter|googletag|gtm/.test(m[1])))
      .map((m) => (m[1] ? (scripts[m[1]] ? `<script src="/assets/${scripts[m[1]]}"></script>` : '') : `<script>${m[2]}</script>`))
      .filter((s) => s && !/dataLayer|google_tags|gtag/.test(s)).join('');
    region = baSwap(region.replace(/https?:\/\/(?:www\.)?conquestreforged\.com\//g, '/'));
    emit('/' + slug, layout({ title: meta.title, rawTitle: meta.title, description: meta.description, urlPath: '/' + slug, htmlAttrs: ` data-wf-page="${meta.wfPage}" data-wf-site="${meta.wfSite}"`, body: `<div class="wfs wfs-page">${region}</div>${tail}${BA_JS}` }));
  }
}

// Pack pages are faithful clones of the original Webflow pages (own design, own stylesheet): see clone-packs.mjs
function buildClones() {
  const dir = path.join(SRC, 'clone');
  if (!fs.existsSync(path.join(dir, 'webflow.css'))) return;
  const scripts = JSON.parse(fs.readFileSync(path.join(dir, 'scripts.json'), 'utf8'));
  emitRaw('assets/pack-webflow.css', fs.readFileSync(path.join(dir, 'webflow.css'), 'utf8').replace(/https:\/\/cdn\.prod\.website-files\.com\/[^\s"')]+/g, (u) => {
    const name = decodeURIComponent(u).split('?')[0].split('/').pop().replace(/[^\w.\-]+/g, '_');
    return exists('assets/' + name) ? '/assets/' + name : u;
  }));
  for (const [u, name] of Object.entries(scripts)) emitRaw('assets/' + name, fs.readFileSync(path.join(dir, name)));
  const emitClonePage = (slug, meta, body0) => {
    let body = body0.replace(/<\/script</g, '</script><').replace(/<\/html>\s*$/, '').replace(/<script[^>]*\ssrc="([^"]+)"[^>]*>(?:<\/script>)?/g, (m, u) => (scripts[u] ? `<script src="/assets/${scripts[u]}"></script>` : m));
    body = bedrockPage(baSwap(body.replace(/https?:\/\/(?:www\.)?conquestreforged\.com\//g, '/')));
    const home = slug === 'conquest-pack' ? homeLink('/assets/64b03b7ee3cd3d0a3b4a0fcc_vanilla_logo.webp', 'Conquest_')
      : slug === 'conquest-bedrock' ? homeLink('/assets/64b03b7eef60996503cc3bb0_bedrock_logo.webp', 'Conquest_ Bedrock') : '';
    if (body.includes('fs-copyclip-element')) body = body.includes('</body>') ? body.replace('</body>', COPY_JS + '</body>') : body + COPY_JS;
    body = body.includes('</body>') ? body.replace('</body>', BA_JS + home + '</body>') : body + BA_JS + home;
    const out = `<!DOCTYPE html><html data-wf-page="${meta.wfPage}" data-wf-site="${meta.wfSite}" lang="en"><head><meta charset="utf-8"><title>${esc(meta.title)}</title><meta name="description" content="${esc(meta.description)}"><meta property="og:title" content="${esc(meta.title)}"><meta property="og:description" content="${esc(meta.description)}"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/assets/pack-webflow.css"><script>!function(o,c){var n=c.documentElement,t=" w-mod-";n.className+=t+"js",("ontouchstart"in o||o.DocumentTouch&&c instanceof DocumentTouch)&&(n.className+=t+"touch")}(window,document);</script>${ICON}<style>.truncate{white-space:nowrap;text-overflow:ellipsis}</style>${(meta.headScripts || []).map((u) => `<script async src="${u}"></script>`).join('')}</head>${body}</html>`;
    if (slug === '404') emitRaw('404.html', out); else emit('/' + slug, out);
  };
  // reference pages built from data (src/data/conquest/*.json + src/content/conquest/*.shell.html)
  const dataDir = path.join(SRC, 'data', 'conquest');
  const dataPages = fs.existsSync(dataDir) ? fs.readdirSync(dataDir).filter((n) => n.endsWith('.json')).map((n) => n.replace('.json', '')) : [];
  for (const name of dataPages) {
    const d = JSON.parse(fs.readFileSync(path.join(dataDir, name + '.json'), 'utf8'));
    let shell = fs.readFileSync(path.join(SRC, 'content', 'conquest', name + '.shell.html'), 'utf8');
    shell = shell.replace(/<!--LIST (\d+)-->/g, (m, n) => d.lists[+n].items.map((it) => renderConquestItem(it, d.lists[+n].cfg)).join(''));
    emitClonePage(`conquest/conquest-${name}`, d.meta, shell);
  }
  // block catalog (/catalog) from src/data/catalog.json + src/content/catalog.shell.html
  if (exists('data', 'catalog.json')) {
    const c = JSON.parse(readText('data', 'catalog.json'));
    const shell = readText('content', 'catalog.shell.html').replace(/<!--LIST (\d+)-->/g, (m, n) => c.sections[+n].items.map((it) => renderCatalogItem(it, c.sections[+n].wid)).join(''));
    emitClonePage('catalog', c.meta, shell);
  }
  for (const f0 of fs.readdirSync(dir).filter((n) => n.endsWith('.body.html') && !CHROME_CLONES.includes(n.replace('.body.html', '')))) {
    const slug = f0.replace('.body.html', '').replace(/__/g, '/');
    if (dataPages.some((p) => slug === `conquest/conquest-${p}`) || slug === 'catalog') continue;
    const meta = JSON.parse(fs.readFileSync(path.join(dir, f0.replace('.body.html', '.meta.json')), 'utf8'));
    emitClonePage(slug, meta, fs.readFileSync(path.join(dir, f0), 'utf8'));
  }
}

// ---------- Historia: Rome product page (src/historia/ template + src/data/historia.json; see historia-tools/) ----------
function buildHistoria() {
  if (!exists('historia', 'index.html') || !exists('data', 'historia.json')) return;
  const h = site.historia || {};
  const d = readJSON('data', 'historia.json');
  const css = readText('historia', 'historia.css');
  const js = readText('historia', 'historia.js');
  const v = (s) => crypto.createHash('md5').update(s).digest('hex').slice(0, 8);
  emitRaw('assets/historia/historia.css', css);
  emitRaw('assets/historia/historia.js', js);
  const live = !!(h.published && h.marketplaceUrl);
  const nItems = d.groups.reduce((n, g) => n + g.items.length, 0);
  const gallery = d.shots.filter((s) => s !== 'marketingkeyart').map((s) => `<a href="/assets/historia/shots/${s}-1600.webp"><img src="/assets/historia/shots/${s}-800.webp" srcset="/assets/historia/shots/${s}-800.webp 800w, /assets/historia/shots/${s}-1600.webp 1600w" sizes="(max-width: 860px) 50vw, 33vw" alt="${esc((h.captions || {})[s] || 'Historia: Rome')}" loading="lazy"><figcaption>${esc((h.captions || {})[s] || '')}</figcaption></a>`).join('');
  // citizens with several looks cycle through them (historia.js)
  const citizens = d.citizens.map((c) => `<div class="citizen${c.imgs.length > 1 ? ' cycles' : ''}"><div class="cz-imgs">${c.imgs.map((src, i) => `<img${i ? '' : ' class="on"'} src="${src}" alt="" loading="lazy" width="128" height="128">`).join('')}</div><span>${esc(c.name)}</span>${c.imgs.length > 1 ? `<small>${c.imgs.length} looks</small>` : ''}</div>`).join('');
  const townsfolk = (d.townsfolk || []).map((src) => `<img src="${src}" alt="" loading="lazy" width="88" height="88">`).join('');
  const double = d.doubleSlabs.map((s) => `<div class="ds${s.base ? ' has-base' : ''}"><div class="ds-img">${s.base ? `<img class="base" src="${s.base}" alt="" loading="lazy">` : ''}<img class="top" src="${s.img}" alt="" loading="lazy"></div><span class="ds-name">${esc(s.name)}</span></div>`).join('');
  const tabs = `<button type="button" class="on" data-group="" role="tab" aria-selected="true">All <small>${nItems}</small></button>` + d.groups.map((g) => `<button type="button" data-group="${g.key}" role="tab" aria-selected="false">${esc(g.label)} <small>${g.items.length}</small></button>`).join('');
  // tooltip: the pack's lore line + what the block is made from in survival (make_data.py recipes)
  const ING = d.ingredients || {};
  const VIA = { stonecutter: 'in the stonecutter', 'crafting table': 'at the crafting table' };
  const make = (m) => (m && ING[m.from]
    ? `<span class="make"><img src="${ING[m.from].img}" alt="" width="32" height="32" loading="lazy"><span><span class="mk-from">${esc(ING[m.from].name)}</span><span class="mk-via">${esc(m.via.map((v) => VIA[v] || v).join(', then '))}</span></span></span>`
    : '');
  const tip = (it) => (it.lore || it.make ? `<span class="tip">${it.lore ? `<span class="lore">${esc(it.lore)}</span>` : ''}${make(it.make)}</span>` : '');
  const items = d.groups.flatMap((g) => g.items.map((it) => `<div class="item" data-group="${g.key}" data-search="${esc(`${it.name} ${it.sub} ${g.label}`.toLowerCase())}"><img src="${it.img}" alt="" loading="lazy" width="96" height="96"><b>${esc(it.name)}</b>${it.sub ? `<i>${esc(it.sub)}</i>` : ''}${it.note ? `<em class="note">${esc(it.note)}</em>` : ''}${tip(it)}</div>`)).join('');
  // armoury: piece buttons (grouped by slot), trim chips, material swatches + the data the page script recolours with
  const A = d.armor || { pieces: [], patterns: [], materials: [] };
  const slotLabel = { helmet: 'Helmets', chestplate: 'Chestplates', leggings: 'Leggings', boots: 'Boots' };
  const armorPieces = [...new Set(A.pieces.map((p) => p.slot))].map((slot) => `<div class="arm-slot"><span>${slotLabel[slot] || slot}</span><div>${A.pieces.filter((p) => p.slot === slot).map((p) => `<button type="button" data-piece="${p.id}" title="${esc(p.name)}"><img src="${p.views.front.base}" alt="${esc(p.name)}" width="64" height="64" loading="lazy"></button>`).join('')}</div></div>`).join('');
  const armorTrims = `<button type="button" data-trim="">None</button>` + A.patterns.map((t) => `<button type="button" data-trim="${t}">${esc(t[0].toUpperCase() + t.slice(1))}</button>`).join('');
  const armorMats = A.materials.map((m) => `<button type="button" data-mat="${m.id}" title="${esc(m.name)}" style="--c1:${m.palette[1]};--c2:${m.palette[4]}"><i></i><span>${esc(m.name)}</span></button>`).join('');
  const armorData = JSON.stringify(A).replace(/</g, '\\u003c');
  const mobs = d.mobs.map((m) => `<div class="mob" data-kind="${m.kind}"><img src="${m.idle || m.img}" data-still="${m.img}"${m.idle ? ` data-idle="${m.idle}"` : ''}${m.walk ? ` data-walk="${m.walk}"` : ''} alt="${esc(m.name)}" loading="lazy" width="170" height="170"><b>${esc(m.name)}</b><span>replaces the ${esc(m.replaces)}</span></div>`).join('');
  const bpPath = h.bpFile && path.join(SRC, h.bpFile);
  const bpExists = bpPath && fs.existsSync(bpPath);
  // the add-on is only deployed (and the button only works) once the page is published on release day
  if (bpExists && h.published) emitRaw(h.bpFile.slice(1), fs.readFileSync(bpPath));
  const size = bpExists ? `${(fs.statSync(bpPath).size / 1048576).toFixed(1)} MB` : '—';
  const bpButton = bpExists && h.published
    ? `<a class="btn btn-gold" href="${h.bpFile}" download>Download .mcaddon</a>`
    : `<a class="btn btn-gold" aria-disabled="true">Available on release day</a>`;
  if (!bpExists) warnings.push(`historia: behaviour pack ${h.bpFile} not in src/ yet (download button disabled)`);
  let html = readText('historia', 'index.html')
    .replace(/{{SITE_URL}}/g, site.url)
    .replace(/{{CSS_V}}/g, v(css)).replace(/{{JS_V}}/g, v(js))
    .replace(/{{ROBOTS}}/g, h.published ? '' : '<meta name="robots" content="noindex, nofollow">')
    .replace(/{{MARKETPLACE_URL}}/g, esc(live ? h.marketplaceUrl : '#behavior-pack'))
    .replace(/{{CTA_LABEL}}/g, esc(live ? h.ctaLive : h.ctaComing))
    .replace(/{{RELEASE_LINE}}/g, esc(live ? 'Now on the Minecraft Marketplace' : h.releaseLine))
    .replace(/{{N_BLOCKS}}/g, `${Math.floor(nItems / 50) * 50}+`)
    .replace(/{{N_MOBS}}/g, `${Math.floor(d.mobs.length / 5) * 5}+`)
    .replace(/{{N_CITIZENS}}/g, `${d.citizens.length}`)
    .replace(/{{N_DOUBLE}}/g, `${d.doubleSlabs.length}`).replace(/{{N_ITEMS}}/g, `${nItems}`)
    .replace('{{GALLERY}}', gallery).replace('{{CITIZENS}}', citizens).replace('{{TOWNSFOLK}}', townsfolk)
    .replace(/{{N_TEXTURES}}/g, `${(Math.floor((d.textures || 0) / 100) * 100).toLocaleString('en-US')}+`).replace('{{DOUBLE}}', double)
    .replace('{{ARMOR_PIECES}}', armorPieces).replace('{{ARMOR_TRIMS}}', armorTrims).replace('{{ARMOR_MATS}}', armorMats).replace('{{ARMOR_DATA}}', () => armorData)
    .replace('{{CAT_TABS}}', tabs).replace('{{CAT_ITEMS}}', items).replace('{{MOBS}}', mobs)
    .replace('{{BP_VERSION}}', esc(h.bpVersion || '')).replace('{{BP_MC}}', esc(h.bpMinecraft || '')).replace('{{BP_SIZE}}', size).replace('{{BP_BUTTON}}', bpButton);
  // assets are served as immutable for a year: version every Historia asset URL by its content so changes show up
  const assetHash = {};
  const versioned = html.replace(/\/assets\/historia\/[\w./-]+\.(?:webp|jpg|png|mp4|woff2)/g, (u) => {
    const file = path.join(SRC, u);
    if (!fs.existsSync(file)) return u;
    assetHash[u] ||= crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
    return `${u}?v=${assetHash[u]}`;
  });
  html = versioned;
  // until launch the page exists but is unlisted (noindex, not in the sitemap)
  if (h.published) emit('/historia-rome', html); else emitRaw('historia-rome/index.html', html);
}

// /persona: our Character Creator items on the Marketplace (snapshot from persona-tools/fetch-persona.mjs).
// Styled like /conquest-bedrock: same page shell (pack-webflow.css: dark frame, parchment column) and the shared
// bedrock.css pieces (hero card, wood frames, buttons); persona.css only adds the item cards.
function buildPersona() {
  if (!exists('persona', 'persona.css') || !exists('data', 'persona.json') || !exists('bedrock', 'bedrock.css')) return;
  const d = readJSON('data', 'persona.json');
  const css = readText('persona', 'persona.css'), js = readText('persona', 'persona.js'), bx = readText('bedrock', 'bedrock.css');
  const v = (s) => crypto.createHash('md5').update(s).digest('hex').slice(0, 8);
  emitRaw('assets/persona/persona.css', css);
  emitRaw('assets/persona/persona.js', js);
  emitRaw('assets/bedrock/bedrock.css', bx);
  const monthName = new Date(`${d.month}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const items = d.items.filter((i) => i.img || i.thumb);
  const sale = items.filter((i) => i.purchasable);
  const rar = (i) => (i.rarity ? `<span class="pz-rar" data-r="${esc(i.rarity.toLowerCase())}">${esc(i.rarity)}</span>` : '');
  const card = (i, { big = false } = {}) => {
    const pic = i.img
      ? `<img src="${i.img}" data-still="${i.img}"${i.spin ? ` data-spin="${i.spin}"` : ''} alt="" width="360" height="360" loading="lazy">`
      : `<img class="thumb" src="${i.thumb}" alt="" width="256" height="256" loading="lazy">`;
    const badge = !big && i.purchasable ? '<span class="pz-badge">For sale</span>' : '';
    const price = big && i.price ? `<span class="pz-price">${i.price} Minecoins</span>` : '';
    return `<li class="pz-card${i.purchasable ? ' on-sale' : ''}" data-slot="${esc(i.slot)}">${badge}<h3 class="pz-name">${esc(i.name)}</h3><div class="pz-img">${pic}</div><p class="pz-tag"><span>${esc(i.slot)}</span>${rar(i)}</p>${price}</li>`;
  };
  const slots = [...new Set(items.map((i) => i.slot))];
  const tabs = `<button type="button" class="on" data-slot="" role="tab" aria-selected="true">All <small>${items.length}</small></button>`
    + slots.map((s) => `<button type="button" data-slot="${esc(s)}" role="tab" aria-selected="false">${esc(s)} <small>${items.filter((i) => i.slot === s).length}</small></button>`).join('');
  const where = 'In Minecraft (Bedrock Edition), open the <b>Dressing Room</b> and search <b>Conquest Studios</b> in the Character Creator';
  const saleSec = sale.length
    ? `<section class="bx-sec pz-sec" id="for-sale"><h2>For sale in ${esc(monthName)}</h2><p class="bx-hint">${where}</p><ul class="pz-list pz-sale">${sale.map((i) => card(i, { big: true })).join('')}</ul></section>`
    : '';
  const emotes = (d.emotes || []).length
    ? `<section class="bx-sec pz-sec" id="emotes"><h2>Emotes</h2><ul class="pz-list pz-grid">${d.emotes.map((e) => card(e)).join('')}</ul></section>` : '';
  // hero: a shelf of items, the ones for sale in the middle
  const shelfItems = [...items.filter((i) => i.img && !i.purchasable).slice(0, 4), ...sale.filter((i) => i.img), ...items.filter((i) => i.img && !i.purchasable).slice(4, 8)].slice(0, 9);
  const shelf = shelfItems.map((i, n) => `<img src="${i.img}" alt="" width="360" height="360" style="--d:${Math.min(Math.abs(n - (shelfItems.length - 1) / 2), 4)}">`).join('');
  const hero = `<section class="bx-sec bx-hero"><div class="bx-hero-logo"><img src="/assets/64b03b7eef60996503cc3bb0_bedrock_logo.webp" alt="Conquest_ Bedrock Edition" width="300" height="300"></div><div class="bx-hero-text"><span class="bx-kicker">Bedrock Edition · Character Creator</span><h1>Minecraft Fashion</h1><p>Helmets, hats, robes, wings and more: our Character Creator items, made by Conquest Studios for the Minecraft Marketplace.</p><div class="bx-dl-row">${sale.length ? `<a class="bx-btn" href="#for-sale">For sale now</a>` : ''}<a class="bx-btn bx-btn-ghost" href="#collection">The collection</a></div></div></section>`;
  const title = 'Minecraft Fashion: Character Creator items | ' + site.name;
  const description = 'Conquest Studios’ Character Creator items for Minecraft Bedrock Edition: helmets, hats, robes, wings and more, and which ones are for sale right now.';
  const og = sale[0]?.img || items[0]?.img;
  const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${site.url}/persona">
${ICON}
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="${og ? site.url + og : site.logo}">
<meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="/assets/pack-webflow.css">
<link rel="stylesheet" href="/assets/bedrock/bedrock.css?v=${v(bx)}">
<link rel="stylesheet" href="/assets/persona/persona.css?v=${v(css)}">
</head>
<body class="body-6 bx-page pz-page">
<header class="pz-shelf"><a class="pz-home" href="/"><img src="${site.logo}" alt="" width="44" height="44">Conquest Reforged</a><div class="pz-shelf-row" aria-hidden="true">${shelf}</div></header>
<div class="div-block-234"><div class="div-block-235 pz" data-month="${esc(d.month)}">
${hero}
${saleSec}
<section class="bx-sec pz-sec" id="collection"><h2>The collection</h2><p class="bx-lead">All ${items.length} of our Character Creator items.</p><p class="bx-hint"><b>Hover</b> or tap an item to turn it around</p><div class="pz-tabs" role="tablist">${tabs}</div><ul class="pz-list pz-grid">${items.map((i) => card(i)).join('')}</ul></section>
${emotes}
</div></div>
<div class="w-layout-blockcontainer container-3 w-container"><a href="https://x.com/conreforged" target="_blank" class="socials w-inline-block"><img src="/assets/66f2db0cb85b91ce0b41c83b_X.webp" loading="lazy" alt="X"></a><a href="https://www.instagram.com/conquest_studios/" target="_blank" class="socials w-inline-block"><img src="/assets/66f2db0ce40da138632ad1f3_instagram.webp" loading="lazy" alt="Instagram"></a><a href="https://t.co/bE0dNvNgWQ" target="_blank" class="socials w-inline-block"><img src="/assets/66f2db0c5660057f1be44606_discord.webp" loading="lazy" alt="Discord"></a></div>
<script src="/assets/persona/persona.js?v=${v(js)}" defer></script>
</body>
</html>`;
  // assets are cached as immutable: version item pictures by content
  const html = page.replace(/\/assets\/persona\/[\w.-]+\.(?:webp|png)/g, (u) => {
    const f = path.join(SRC, u);
    return fs.existsSync(f) ? `${u}?v=${crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex').slice(0, 8)}` : u;
  });
  emit('/persona', html);
}

// ---------- community contests (/contests) ----------
// The pages are shells in the /persona style (pack-webflow.css frame, bedrock.css wood cards); the data
// lives in D1/R2 behind the Worker in worker/, and src/contests/contests.js draws the pages from /api/*.
//   /contests          list of contests (in the sitemap)
//   /contests/view     template the Worker serves for /contests/<id>, filling in the %%CT_*%% fields
//   /contests/staff    staff tools (staff.js), noindex
function buildContests() {
  if (!exists('contests', 'contests.css') || !exists('bedrock', 'bedrock.css')) return;
  const v = (s) => crypto.createHash('md5').update(s).digest('hex').slice(0, 8);
  const css = readText('contests', 'contests.css'), js = readText('contests', 'contests.js'), sjs = readText('contests', 'staff.js'), bx = readText('bedrock', 'bedrock.css');
  emitRaw('assets/contests/contests.css', css);
  emitRaw('assets/contests/contests.js', js);
  emitRaw('assets/contests/staff.js', sjs);
  emitRaw('assets/bedrock/bedrock.css', bx);
  const cfg = site.contests || {};
  const hero = cfg.heroImage && exists(cfg.heroImage.slice(1)) ? cfg.heroImage : '';
  const ogDefault = site.url + (hero || site.logo);
  // the sign-in cookie notice under every contest page (not on /privacy itself)
  const foot = '<footer class="ct-foot"><p>Signing in with Discord sets one cookie, which keeps you signed in on this device for 30 days. No tracking or advertising cookies. <a href="/privacy">Privacy</a></p></footer>';
  const shell = ({ kind, title, description, canonical, heroInner, main, robots = '', scripts = ['contests.js'] }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
${robots}<link rel="canonical" href="${canonical}">
${ICON}
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(site.name)}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${ogDefault}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#120d09">
<link rel="stylesheet" href="/assets/pack-webflow.css">
<link rel="stylesheet" href="/assets/bedrock/bedrock.css?v=${v(bx)}">
<link rel="stylesheet" href="/assets/contests/contests.css?v=${v(css)}">
</head>
<body class="body-6 bx-page ct-page ct-${kind}" data-contest="${kind === 'view' ? '%%CT_ID%%' : ''}" data-hero="${hero}" data-discord="${esc(cfg.discord || '')}">
<header class="ct-hero">
<div class="ct-hero-bg" aria-hidden="true"></div>
<nav class="ct-top" aria-label="Site"><a class="ct-home" href="/"><img src="${site.logo}" alt="" width="44" height="44"><span>${esc(site.name)}</span></a><a class="ct-toplink" href="/contests">All contests</a><div class="ct-user" data-user></div></nav>
<div class="ct-hero-in">${heroInner}</div>
</header>
<div class="div-block-234"><main class="div-block-235 ct-col" id="main">
${main}
${kind === 'privacy' ? '' : foot}
<noscript><section class="bx-sec ct-narrow"><div class="ct-card"><p>The contest pages need JavaScript to show the entries and the voting.</p></div></section></noscript>
</main></div>
<div class="w-layout-blockcontainer container-3 w-container"><a href="https://x.com/conreforged" target="_blank" rel="noopener" class="socials w-inline-block"><img src="/assets/66f2db0cb85b91ce0b41c83b_X.webp" loading="lazy" alt="X"></a><a href="https://www.instagram.com/conquest_studios/" target="_blank" rel="noopener" class="socials w-inline-block"><img src="/assets/66f2db0ce40da138632ad1f3_instagram.webp" loading="lazy" alt="Instagram"></a><a href="https://t.co/bE0dNvNgWQ" target="_blank" rel="noopener" class="socials w-inline-block"><img src="/assets/66f2db0c5660057f1be44606_discord.webp" loading="lazy" alt="Discord"></a></div>
${scripts.map((s) => `<script src="/assets/contests/${s}?v=${v(s === 'staff.js' ? sjs : js)}" defer></script>`).join('\n')}
</body>
</html>`;
  const loading = '<div class="ct-loading" data-loading><span></span><span></span><span></span></div>';

  const listTitle = esc(`Community contests | ${site.name}`);
  const listDesc = esc('Build and art contests from the Conquest Reforged community. Browse the entries, vote for your top 3 with your Discord account and see the winners.');
  emit('/contests', shell({
    kind: 'list', title: listTitle, description: listDesc, canonical: `${site.url}/contests`,
    heroInner: '<span class="ct-kicker">Conquest Reforged community</span><h1 class="ct-title ct-title-xl">Contests</h1><p class="ct-lead">Build and art contests for the community. Browse the entries, vote for your favourite three with your Discord account, and see who takes the crown.</p>',
    main: `<div class="ct-app" data-app>${loading}</div>`,
  }));
  // %%CT_*%% are filled in per contest by the Worker (worker/contests.js contestPage)
  emitRaw('contests/view/index.html', shell({
    kind: 'view', title: '%%CT_TITLE%%', description: '%%CT_DESC%%', canonical: '%%CT_URL%%',
    heroInner: '<span class="ct-kicker">Community contest</span><h1 class="ct-title">%%CT_HEADING%%</h1><p class="ct-theme">%%CT_THEME%%</p><div class="ct-status" data-status></div>',
    main: `<div class="ct-app" data-app>${loading}</div>`,
  }));
  emitRaw('contests/staff/index.html', shell({
    kind: 'staff', title: esc(`Contest staff | ${site.name}`), description: esc('Contest tools for the Conquest Reforged staff.'), canonical: `${site.url}/contests/staff`,
    robots: '<meta name="robots" content="noindex, nofollow">\n',
    heroInner: '<span class="ct-kicker">Staff only</span><h1 class="ct-title ct-title-xl">Contest desk</h1><p class="ct-lead">Create contests, add the entries and keep an eye on the vote.</p>',
    main: `<div class="ct-app" data-staff>${loading}</div>`,
    scripts: ['contests.js', 'staff.js'],
  }));
  // /privacy: what the site, the contest sign-in and the community bot store (text in src/contests/privacy.html)
  if (exists('contests', 'privacy.html')) {
    const PRIVACY_UPDATED = '4 December 2026';
    emit('/privacy', shell({
      kind: 'privacy', title: esc(`Privacy | ${site.name}`), canonical: `${site.url}/privacy`,
      description: esc('What conquestreforged.com and the Conquest Reforged community Discord bot store about you, and why.'),
      heroInner: `<span class="ct-kicker">${esc(site.name)}</span><h1 class="ct-title ct-title-xl">Privacy</h1><p class="ct-lead">What this site and our community Discord bot store about you, and why. Last updated ${PRIVACY_UPDATED}.</p>`,
      main: readText('contests', 'privacy.html').replace(/<!--[\s\S]*?-->\s*/g, ''),
    }));
  }
}

// /downloads: step picker (Minecraft version → modpack or mod → loader → launcher) with a "Your download" box,
// styled with the mod's own GUI textures (src/assets/downloads/gui). Data: src/data/downloads.json (Modrinth
// snapshot, downloads-tools/fetch-downloads.mjs; the page refreshes it from the Modrinth API in the browser) and
// src/data/downloads-config.json (launchers, install steps, Patreon, world converters). Script/styles: src/downloads/.
function buildDownloads() {
  if (!exists('downloads', 'downloads.js') || !exists('data', 'downloads.json')) return;
  const d = readJSON('data', 'downloads.json'), cfg = readJSON('data', 'downloads-config.json');
  const css = readText('downloads', 'downloads.css'), js = readText('downloads', 'downloads.js');
  const v = (s) => crypto.createHash('md5').update(s).digest('hex').slice(0, 8);
  emitRaw('assets/downloads/downloads.css', css);
  emitRaw('assets/downloads/downloads.js', js);
  // snapshot for the page: per project the newest release (and newest build) for each Minecraft version + loader
  const versions = {};
  for (const [k, list] of Object.entries(d.versions)) {
    const keep = new Set();
    for (const x of list) for (const mc of x.mc) for (const l of x.loaders) {
      const id = `${mc} ${l}`;
      if (!keep.has('any ' + id)) { keep.add('any ' + id); x._keep = true; }
      if (x.type === 'release' && !keep.has('rel ' + id)) { keep.add('rel ' + id); x._keep = true; }
    }
    versions[k] = list.filter((x) => x._keep).map(({ _keep, ...x }) => ({ ...x, files: x.files.filter((f) => f.primary).slice(0, 1).concat(x.files.some((f) => f.primary) ? [] : x.files.slice(0, 1)) }));
  }
  const usedLibs = new Set(Object.values(versions).flat().flatMap((x) => x.deps.map((dd) => dd.id)));
  const libs = Object.fromEntries(Object.entries(d.libs).filter(([id]) => usedLibs.has(id)).map(([id, l]) => [id, { slug: l.slug, title: l.title, type: l.type }]));
  const snap = { fetchedAt: d.fetchedAt, projects: d.projects, versions, libs };
  const json = (o) => JSON.stringify(o).replace(/</g, '\\u003c');
  const day = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const size = (b) => (b >= 1048576 ? `${Math.round(b / 1048576)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  const mpage = (k) => `https://modrinth.com/${d.projects[k].type}/${d.projects[k].slug}`;
  const g = (n) => `/assets/downloads/gui/${n}`;

  // resource pack: newest per Minecraft version, only for the versions before it was built into the mod
  const mcNum = (s) => s.split('.').map(Number);
  const mcBefore = (a, b) => { const x = mcNum(a), y = mcNum(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); return false; };
  const rp = [];
  for (const x of d.versions.resourcePack || []) {
    const mc = x.mc[x.mc.length - 1];
    if (cfg.resourcePackBuiltInFrom && !mcBefore(mc, cfg.resourcePackBuiltInFrom)) continue;
    if (!rp.some((r) => r.mc === mc)) rp.push({ mc, x });
  }
  rp.sort((a, b) => (mcBefore(a.mc, b.mc) ? 1 : -1));
  const rpList = rp.map(({ mc, x }) => {
    const f = x.files.find((ff) => ff.primary) || x.files[0];
    return `<a class="dl-chip" href="${f.url}"><b>${esc(mc)}</b><span>${esc(x.version)} · ${size(f.size)}</span></a>`;
  }).join('');
  const pt = cfg.patreon || {};
  const join = pt.join || pt.url;
  const conv = cfg.converters || { items: [], tips: [] };
  const noscript = `<noscript><p class="dl-nojs">This page needs JavaScript to pick a version. Without it, get the <a href="${mpage('packFabric')}">Fabric modpack</a> or the <a href="${mpage('packForge')}">Forge modpack</a> on Modrinth, or <a href="${mpage('mod')}">the mod itself</a>.</p></noscript>`;

  const body = `<link rel="stylesheet" href="/assets/downloads/downloads.css?v=${v(css)}">
<main class="page dl">
<h1 class="heading">Downloads</h1>
<p class="dl-intro">Choose your Minecraft version and how you'd like to install Conquest Reforged. The <b>Your download</b> box shows exactly what to get, and the steps below tell you how to install it.</p>
<div class="dl-app" id="dl-app">
<div class="dl-col">
<section class="dl-step" data-step="mc"><h2><span class="dl-n">Step 1</span> Minecraft version</h2><div class="dl-opts"></div></section>
<section class="dl-step" data-step="how"><h2><span class="dl-n">Step 2</span> How to install</h2><div class="dl-opts dl-two"></div></section>
<section class="dl-step" data-step="loader"><h2><span class="dl-n">Step 3</span> Mod loader</h2><div class="dl-opts dl-two"></div></section>
<section class="dl-step" data-step="launcher"><h2><span class="dl-n">Step 4</span> Launcher</h2><div class="dl-opts dl-rows"></div></section>
</div>
<aside class="dl-panel" aria-live="polite"><div class="dl-panel-top"><img src="${g('frame-top.png')}" alt="" width="352" height="36"><span>Your download</span></div><div class="dl-panel-body">${noscript}</div></aside>
<section class="dl-how"><h3>How to install</h3><ol></ol><p class="dl-how-foot"></p></section>
</div>

<section class="dl-sec" id="more"><h2>More downloads</h2>
<div class="dl-cards">
<article class="dl-card"><h3>Conquest Reforged Resource Pack</h3><p>Connected textures, a custom sky and biome colors for the mod. ${cfg.resourcePackBuiltInFrom ? `From Minecraft ${esc(cfg.resourcePackBuiltInFrom)} on it's built into the mod; for older versions you need it. ` : ''}The modpacks already include it. It is not a standalone pack.</p><div class="dl-chips">${rpList}</div><a class="dl-more" href="${mpage('resourcePack')}" target="_blank" rel="noopener">All versions on Modrinth →</a></article>
<article class="dl-card"><h3>Conquest_ resource pack</h3><p>The original Conquest_ resource pack. Conquest Reforged is its spiritual successor.</p><a class="dl-btn" href="/conquest-pack">Conquest_ for Java</a><a class="dl-btn" href="/conquest-bedrock">Conquest_ for Bedrock</a></article>
<article class="dl-card dl-conv"><h3>World converters <em class="dl-tag">Legacy</em></h3><p>${esc(conv.note || '')}</p><div class="dl-btns">${conv.items.map((c) => `<a class="dl-btn" href="${esc(c.url)}" target="_blank" rel="noopener" title="${esc(c.label)}">${esc(c.from)} → ${esc(c.to)}</a>`).join('')}</div><details><summary>Read this before converting</summary><ul>${conv.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></details></article>
</div>
</section>

<section class="dl-sec dl-help"><h2>Stuck?</h2><p>Most problems are answered in the <a href="/faq">FAQ</a> and the <a href="/guides">guides</a>. Still stuck? Ask in the <a href="https://discord.gg/ZagrZvn" target="_blank" rel="noopener">#support channel on our Discord</a>.</p></section>
</main>
<script type="application/json" id="dl-data">${json(snap)}</script>
<script type="application/json" id="dl-config">${json({ memoryGB: cfg.memoryGB, resourcePackBuiltInFrom: cfg.resourcePackBuiltInFrom, betas: cfg.betas || [], optifine: cfg.optifine || {}, features: cfg.features || {}, curseforge: cfg.curseforge || null, tiers: (pt.tiers || []).map((t) => ({ name: t.name, price: t.price })), patreonJoin: join, launchers: cfg.launchers, modSteps: cfg.modSteps })}</script>
<script src="/assets/downloads/downloads.js?v=${v(js)}" defer></script>`;
  emit('/downloads', layout({ title: 'Downloads', description: 'Download Conquest Reforged: the modpack or the mod for every Minecraft version, with install steps for your launcher.', urlPath: '/downloads', body }));
}

// ---------- run ----------
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });
emitRaw('styles.css', cssHash.css);
emitRaw('assets/wf-scoped.css', wfScoped.css);
if (exists('assets')) fs.cpSync(path.join(SRC, 'assets'), path.join(DIST, 'assets'), { recursive: true });
for (const f of ['favicon.ico', 'apple-touch-icon.png']) if (exists('assets/' + f)) fs.copyFileSync(path.join(SRC, 'assets', f), path.join(DIST, f));

const posts = loadPosts();
buildHome();
buildMarkdownPage('info.md', '/info');
buildMarkdownPage('downloads.md', '/downloads');
buildMarkdownPage('faq.md', '/faq');
buildClones();
buildHistoria();
buildPersona();
buildContests();
buildChromeClones();
buildDownloads();
buildNews(posts);
buildShowcases();
buildServers();
buildYoutubers();
buildGuides();
buildTeam();
buildSearch();

emitRaw('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${site.url}/sitemap.xml\n`);
// pages designed in Webstudio are not in `generated`, so list them too
const wsUrls = [];
(function scan(d, rel = '') {
  const dir = path.join(SRC, 'webstudio', d);
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && e.name !== 'assets') scan(path.join(d, e.name), rel + '/' + e.name);
  }
  if (fs.existsSync(path.join(dir, 'index.html'))) wsUrls.push(rel || '/');
})('');
const sitemapUrls = [...new Set([...generated.filter((u) => !u.endsWith('.html')), ...wsUrls])];
emitRaw('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemapUrls.map((u) => `<url><loc>${site.url}${u === '/' ? '' : u}</loc></url>`).join('')}</urlset>`);
// Old Webflow URLs that no longer exist as pages, and short links (/historiarome).
emitRaw('_redirects', `/historiarome /historia-rome 301
/historiarome/ /historia-rome 301
/server-categories/* /serverslist/servers 301
/showcase-categories/* /showcases 301
/guide-categories/* /guides 301
/contact /team 301
/download-instructions /downloads 301
`);
emitRaw('_headers', `/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n/styles.css\n  Cache-Control: public, max-age=3600\n`);

// ---------- Webstudio pages ----------
// Drop a Webstudio static export (CLI `build --template ssg`, or the downloaded zip) into
// src/webstudio/. Its files are copied over dist/, so any page it contains replaces ours.
const WS = path.join(SRC, 'webstudio');
const wsPages = [];
function landingCard() {
  const c = site.bedrockCard;
  if (!c || !exists('landing', 'bedrock-card.js')) return { head: '', body: '' };
  const css = readText('landing', 'bedrock-card.css'), js = readText('landing', 'bedrock-card.js');
  const v = (s) => crypto.createHash('md5').update(s).digest('hex').slice(0, 8);
  for (const e of c.entries) for (const u of [e.bg, e.logo, e.badge, c.headLogo]) if (u && !exists(u.slice(1))) warnings.push(`bedrockCard: missing image ${u}`);
  // images are cached as immutable: version them by content so a replaced picture (e.g. persona/landing.webp) shows up
  const ver = (u) => (u && exists(u.slice(1)) ? `${u}?v=${crypto.createHash('md5').update(fs.readFileSync(path.join(SRC, u))).digest('hex').slice(0, 8)}` : u);
  const cv = { ...c, headLogo: ver(c.headLogo), entries: c.entries.map((e) => ({ ...e, bg: ver(e.bg), logo: ver(e.logo), badge: ver(e.badge) })) };
  fs.mkdirSync(path.join(DIST, 'assets', 'landing'), { recursive: true });
  fs.writeFileSync(path.join(DIST, 'assets', 'landing', 'bedrock-card.css'), css);
  fs.writeFileSync(path.join(DIST, 'assets', 'landing', 'bedrock-card.js'), js);
  return {
    head: `<link rel="stylesheet" href="/assets/landing/bedrock-card.css?v=${v(css)}">`,
    body: `<script>window.BX_CARD=${JSON.stringify(cv).replace(/</g, '\\u003c')};</script><script src="/assets/landing/bedrock-card.js?v=${v(js)}"></script>`,
  };
}
const wsSkip = (p) => CHROME_CLONES.includes(path.relative(WS, p).split(path.sep)[0]);
if (fs.existsSync(WS)) {
  fs.cpSync(WS, DIST, { recursive: true, filter: (src) => !wsSkip(src) });
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (wsSkip(p)) continue;
      if (e.isDirectory()) walk(p);
      else if (e.name === 'index.html') wsPages.push('/' + path.relative(WS, d).split(path.sep).join('/'));
    }
  })(WS);
  // Webstudio pages are a React app: after loading, React re-renders HTML Embeds and drops whatever their
  // inline <script>s set up. Park those scripts, then re-run them once the page has settled.
  const RUN_EMBEDS = `<script>(function(){var done=0,t;function run(){if(done)return;done=1;document.querySelectorAll('.w-html-embed script').forEach(function(s){var n=document.createElement('script');n.text=s.textContent;s.parentNode.replaceChild(n,s)})}function settle(){clearTimeout(t);t=setTimeout(run,350)}function go(){settle();var o=new MutationObserver(settle);o.observe(document.body,{childList:true,subtree:true});setTimeout(function(){o.disconnect();run()},4000)}if(document.readyState==='complete')go();else addEventListener('load',go)})();</script>`;
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (wsSkip(p)) continue;
      if (e.isDirectory()) { walk(p); continue; }
      if (e.name !== 'index.html') continue;
      const out = path.join(DIST, path.relative(WS, p));
      const html = fs.readFileSync(out, 'utf8');
      if (!/<script>/.test(html)) continue;
      // landing page: the Bedrock card cycles through our Bedrock content and opens a menu (src/landing/)
      const card = path.relative(WS, p) === 'index.html' ? landingCard() : { head: '', body: '' };
      if (path.relative(WS, p).split(path.sep).join('/') === 'mod/index.html') card.body += homeLink(site.logo, 'Conquest Reforged');
      // header (holds the fixed search button) must sit above the fixed footer bar
      fs.writeFileSync(out, html.replace(/<script>/g, '<script type="text/plain">').replace(/<video src="([^"]*)" poster=/g, '<video data-src="$1" poster=').replace('</head>', ICON + FIX_CSS + card.head + '</head>').replace('</body>', BG_VIDEO_JS + RUN_EMBEDS + FIX_JS + card.body + '</body>'));
    }
  })(WS);
  // the page bundles hold each HTML Embed's code too: React re-renders embeds from it after loading
  const entries = path.join(DIST, 'assets', 'entries');
  if (fs.existsSync(entries)) for (const f of fs.readdirSync(entries)) {
    if (!f.endsWith('.js')) continue;
    const p = path.join(entries, f), js = fs.readFileSync(p, 'utf8');
    if (/<video src="[^"]*" poster=/.test(js)) fs.writeFileSync(p, js.replace(/<video src="([^"]*)" poster=/g, '<video data-src="$1" poster='));
  }
  // Images pasted into Webstudio as HTML keep editor URLs like /cgi/asset/<name>_<21-char id>.webp.
  // Point them at our local copy /assets/<name>.webp when we have one.
  let rewritten = 0;
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(html|css|js)$/.test(e.name)) continue;
      const before = fs.readFileSync(p, 'utf8');
      const after = before.replace(/\/cgi\/(?:asset|image)\/([^"'\s?)\\]+?)_[A-Za-z0-9_-]{21}(\.\w+)(?:\?[^"'\s)\\]*)?/g, (m, name, ext) =>
        exists(`assets/${name}${ext}`) ? (rewritten++, `/assets/${name}${ext}`) : m);
      if (after !== before) fs.writeFileSync(p, after);
    }
  })(DIST);
  console.log(`Copied Webstudio export (${wsPages.length} pages, ${rewritten} editor image URLs rewritten)`);
}

// ---------- link check ----------
const known = new Set([...generated, ...wsPages].map((u) => u.replace(/\/$/, '') || '/'));
const redirectSources = ['/mod', '/contact', '/download-instructions'];
let broken = 0;
for (const u of generated) {
  const rel = u === '/' ? 'index.html' : path.join(u.slice(1), 'index.html');
  const html = fs.readFileSync(path.join(DIST, rel), 'utf8');
  for (const m of html.matchAll(/href="(\/[^"#?]*)/g)) {
    const t = m[1].replace(/\/$/, '') || '/';
    if (t.startsWith('/assets/')) {
      if (!fs.existsSync(path.join(DIST, decodeURIComponent(t)))) { console.warn(`  missing asset on ${u}: ${t}`); broken++; }
      continue;
    }
    if (/\.(css|xml|txt)$/.test(t) || known.has(t) || redirectSources.includes(t)) continue;
    if (/\.\w+$/.test(t) && fs.existsSync(path.join(DIST, decodeURIComponent(t)))) continue; // downloads copied into dist/
    console.warn(`  broken internal link on ${u}: ${m[1]}`);
    broken++;
  }
}
console.log(`Built ${generated.length} pages into dist/  (${posts.length} news posts)`);
warnings.forEach((w) => console.warn('  note: ' + w));
if (broken) { console.error(`${broken} broken internal link(s)`); process.exitCode = 1; }

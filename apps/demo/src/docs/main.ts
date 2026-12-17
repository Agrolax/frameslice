import { Marked, type Tokens } from 'marked';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import './docs.css';
import { PAGES, pageFor, type DocPage } from './pages';

const root = document.getElementById('docs')!;

const md = new Marked({
  gfm: true,
  renderer: {
    code({ text, lang }: Tokens.Code) {
      const esc = escapeHtml(text);
      if (lang === 'mermaid') return `<figure class="diagram"><pre class="mermaid">${esc}</pre></figure>`;
      const label = lang ? `<span class="code-lang">${escapeHtml(LANG[lang] ?? lang)}</span>` : '';
      return `<div class="code">${label}<pre><code>${esc}</code></pre></div>`;
    },
    heading({ tokens, depth, text }: Tokens.Heading) {
      const id = text.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-');
      return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>`;
    },
  },
});

const LANG: Record<string, string> = { js: 'JavaScript', glsl: 'GLSL', wgsl: 'WGSL', ts: 'TypeScript' };

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** /docs, /docs/, /docs/webgpu → the page's slug (undefined for the index). */
function slugFromPath(): string | undefined {
  const m = location.pathname.match(/^\/docs\/?([\w-]*)/);
  return m?.[1] || undefined;
}

function layout(page: DocPage): string {
  const nav = PAGES.map(
    p =>
      `<a href="/docs/${p.slug}" ${p.slug === page.slug ? 'aria-current="page"' : ''}><span class="nav-title">${p.title}</span><span class="nav-blurb">${p.blurb}</span></a>`,
  ).join('');
  return `
    <header class="docs-head">
      <a class="docs-brand" href="/">Frameslice</a>
      <span class="docs-sep">Docs</span>
      <a class="docs-back" href="/">Back to the demo</a>
    </header>
    <div class="docs-body">
      <nav class="docs-nav" aria-label="Docs pages">${nav}</nav>
      <article class="prose">${md.parse(page.markdown) as string}</article>
    </div>`;
}

/** Puts two code blocks that follow each other side by side on wide screens (GLSL next to WGSL). */
function wrapTables(article: Element): void {
  // Wide tables scroll on a phone instead of stretching the page.
  for (const t of Array.from(article.querySelectorAll('table'))) {
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    t.before(wrap);
    wrap.append(t);
  }
}

function pairCode(article: Element): void {
  for (const block of Array.from(article.querySelectorAll(':scope > .code'))) {
    const next = block.nextElementSibling;
    if (!next?.classList.contains('code') || block.parentElement?.classList.contains('pair')) continue;
    const pair = document.createElement('div');
    pair.className = 'pair';
    block.before(pair);
    pair.append(block, next);
  }
}

let mermaidReady: Promise<typeof import('mermaid').default> | null = null;
async function drawDiagrams(article: Element): Promise<void> {
  const nodes = Array.from(article.querySelectorAll<HTMLElement>('pre.mermaid'));
  if (!nodes.length) return;
  mermaidReady ??= import('mermaid').then(m => {
    m.default.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      fontFamily: "'IBM Plex Sans', system-ui, sans-serif",
      themeVariables: {
        primaryColor: '#eaf0e5',
        primaryBorderColor: '#1f4a40',
        primaryTextColor: '#1c2b29',
        lineColor: '#5b6a64',
        secondaryColor: '#fde6bd',
        tertiaryColor: '#ffffff',
        clusterBkg: '#f3f6f0',
        clusterBorder: '#d8e0d2',
        noteBkgColor: '#fde6bd',
        noteBorderColor: '#f5a524',
        actorBkg: '#eaf0e5',
        actorBorder: '#1f4a40',
        fontSize: '15px',
      },
    });
    return m.default;
  });
  const mermaid = await mermaidReady;
  try {
    await mermaid.run({ nodes });
  } catch (err) {
    console.warn('[docs] a diagram failed to draw', err);
  }
}

function render(): void {
  const slug = slugFromPath();
  const page = pageFor(slug);
  // Relative links in the markdown ("webgpu") resolve against /docs/<slug>.
  if (slug !== page.slug) history.replaceState(null, '', `/docs/${page.slug}${location.hash}`);
  document.title = `${page.title} · Frameslice docs`;
  root.innerHTML = layout(page);
  const article = root.querySelector('.prose')!;
  pairCode(article);
  wrapTables(article);
  void drawDiagrams(article);
  if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  else window.scrollTo(0, 0);
}

// Moving between docs pages stays on this page.
root.addEventListener('click', e => {
  const a = (e.target as Element).closest('a');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith('/docs')) return;
  e.preventDefault();
  if (url.pathname === location.pathname && url.hash) {
    history.pushState(null, '', url.hash);
    document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView({ behavior: 'smooth' });
    return;
  }
  history.pushState(null, '', url.pathname + url.hash);
  render();
});
addEventListener('popstate', render);

render();

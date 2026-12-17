/**
 * Static hosting for the built frontend plus SPA history fallback.
 *
 * `index.html` is served with a small injected runtime descriptor so the SPA
 * knows its base path and API prefix (reverse-proxy friendly) without an extra
 * request. Knowledge files are never served from this layer: only rendered
 * documents and whitelisted attachments go through the API.
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import type { Runtime } from '../app.ts';
import { securityHeaders } from './http.ts';

const DEV_PAGE = (apiPrefix: string) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Knowledge Hub</title>
<style>body{font-family:system-ui,-apple-system,"Noto Sans CJK SC",sans-serif;max-width:640px;margin:12vh auto;padding:0 24px;line-height:1.8;color:#1f2328}code{background:#f2f4f7;padding:2px 6px;border-radius:4px}</style>
</head><body>
<h1>Knowledge Hub 后端已启动</h1>
<p>前端静态文件尚未构建。两种方式：</p>
<ol>
<li>开发模式：<code>cd frontend &amp;&amp; npm run dev</code>（Vite 默认 5173，代理 <code>${apiPrefix}</code> 到后端）</li>
<li>生产模式：<code>cd frontend &amp;&amp; npm run build</code>，然后重启服务</li>
</ol>
<p>API 可直接访问：<code>${apiPrefix}/site</code>、<code>${apiPrefix}/spaces</code>、<code>${apiPrefix}/search?q=…</code></p>
</body></html>`;

export function buildIndexHtml(html: string, basePath: string, apiPrefix: string): string {
  const runtime = JSON.stringify({ basePath, apiPrefix }).replace(/</g, '\\u003c');
  const script = `<script>window.__KH__=${runtime};</script>`;
  if (html.includes('</head>')) return html.replace('</head>', `${script}</head>`);
  return `${script}${html}`;
}

export function attachStaticSite(app: Express, runtime: Runtime): void {
  const base = runtime.config.app.base_path === '/' ? '/' : runtime.config.app.base_path.replace(/\/+$/, '');
  const dist = path.resolve(runtime.rootDir, 'frontend/dist');
  const indexFile = path.join(dist, 'index.html');
  const apiPrefix = runtime.config.server.api_prefix;
  const headers = securityHeaders(runtime.config.security);
  const basePath = runtime.config.app.base_path;

  // `index.html` is re-read when it changes on disk: rebuilding the frontend
  // does not require restarting the backend.
  let indexHtml: string | null = null;
  let indexMtime = 0;
  const loadIndex = (): string | null => {
    if (!existsSync(indexFile)) return null;
    try {
      const mtime = statSync(indexFile).mtimeMs;
      if (!indexHtml || mtime !== indexMtime) {
        indexHtml = buildIndexHtml(readFileSync(indexFile, 'utf8'), basePath, apiPrefix);
        indexMtime = mtime;
      }
      return indexHtml;
    } catch {
      return indexHtml;
    }
  };
  loadIndex();

  if (indexHtml) {
    app.use(
      base,
      (req, res, next) => {
        if (req.path.startsWith(apiPrefix) || req.path.startsWith('/api/')) return next();
        headers(req, res, next);
      },
      express.static(dist, {
        index: false,
        maxAge: runtime.config.performance.static_cache_seconds * 1000,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
        },
      }),
    );

    app.use(base, headers, (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (req.path.startsWith(apiPrefix) || req.path.startsWith('/api/')) return next();
      // Missing build artefacts should 404 instead of returning HTML, but
      // document routes legitimately end with `.md`.
      if (req.path.startsWith('/assets/') || /\.(js|mjs|css|map|woff2?|ttf|png|jpe?g|gif|webp|avif|ico|svg)$/i.test(req.path)) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.type('html').send(loadIndex() ?? DEV_PAGE(apiPrefix));
    });
  } else {
    app.use(base, (req, res, next) => {
      if (req.path.startsWith(apiPrefix) || req.path.startsWith('/api/')) return next();
      res.status(200).type('html').send(DEV_PAGE(apiPrefix));
    });
  }

  app.use((req, res) => {
    const pathWithoutBase = base !== '/' && req.path.startsWith(base) ? req.path.slice(base.length - 1) : req.path;
    if (pathWithoutBase.startsWith('/api')) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'unknown endpoint' } });
      return;
    }
    res.status(404).type('text/plain').send('Not found');
  });
}

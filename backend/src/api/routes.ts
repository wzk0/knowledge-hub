/**
 * The complete public API for a single-space knowledge site.
 *
 * There is no configuration, credential, shell or arbitrary-file endpoint here
 * by design — see docs/SECURITY.md.
 */
import express, { Router, type Request, type Response } from 'express';
import type { Runtime } from '../app.ts';
import { browseCategory } from '../content/service.ts';
import { publicSiteConfig } from '../config/load.ts';
import { mimeFor, PathError } from '../core/paths.ts';
import { sanitizeQuestion } from '../agent/service.ts';
import {
  asyncHandler,
  badRequest,
  clientIp,
  corsHandler,
  createRateLimiter,
  HttpError,
  matchesEtag,
  notFound,
  parseIntParam,
  requestLogger,
  securityHeaders,
  stringParam,
  tooManyRequests,
} from './http.ts';

export function buildApiRouter(runtime: Runtime): Router {
  const root = Router();
  const prefix = runtime.config.server.api_prefix;
  const api = Router();
  const spaceId = runtime.config.spaces[0]?.id ?? 'main';
  const space = runtime.config.spaces[0];

  api.use(securityHeaders(runtime.config.security));
  api.use(jsonBodyLimit(runtime));
  api.use(corsHandler(runtime.config.api.cors_origins));
  api.use(requestLogger(runtime.logger, runtime.config.api.access_log));
  api.use(createRateLimiter(() => runtime.config.api, runtime.logger));
  api.use(concurrencyLimiter(runtime.config.performance.max_concurrent_requests));

  /* ---------------- site ---------------- */

  if (runtime.config.api.health_enabled) {
    api.get('/health', (_req, res) => {
      res.json({ ok: true, version: runtime.version, uptimeSeconds: Math.round((Date.now() - runtime.startedAt) / 1000) });
    });
  }

  api.get(
    '/site',
    asyncHandler(async (_req, res) => {
      const site = publicSiteConfig(runtime.loaded, runtime.version);
      const detection = runtime.config.app.status.show && runtime.config.agent.enabled ? await runtime.agent.health() : null;
      const stats = runtime.config.app.home.show_statistics ? await runtime.content.statistics() : null;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ...site,
        status: runtime.config.app.status.show
          ? {
              agent: runtime.config.app.status.show_agent
                ? { enabled: runtime.config.agent.enabled, available: detection?.available ?? false, version: detection?.version ?? null }
                : null,
              version: runtime.config.app.status.show_version ? runtime.version : null,
            }
          : null,
        stats: stats ? { docs: stats.docs, bytes: stats.bytes } : null,
      });
    }),
  );

  if (runtime.config.api.status_enabled) {
    api.get(
      '/status',
      asyncHandler(async (_req, res) => {
        const agent = await runtime.agent.health().catch(() => null);
        const show = runtime.config.app.status;
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          version: show.show_version ? runtime.version : null,
          environment: runtime.config.app.environment,
          uptimeSeconds: Math.round((Date.now() - runtime.startedAt) / 1000),
          agent: show.show_agent
            ? { enabled: runtime.config.agent.enabled, available: agent?.available ?? false, version: agent?.version ?? null, reason: agent?.available ? null : (agent?.reason ?? null) }
            : null,
          git: show.show_git_sync
            ? {
                enabled: runtime.config.git.enabled && Boolean(runtime.config.space.git.enabled),
                lastSuccess: runtime.config.app.status.show_git_sync ? (runtime.git.status(spaceId)[0]?.lastSuccess ?? null) : null,
                lastError: runtime.git.status(spaceId)[0]?.lastError ?? null,
                inProgress: runtime.git.status(spaceId)[0]?.inProgress ?? false,
              }
            : null,
          index: {
            docs: runtime.index.docCount,
            terms: runtime.index.termCount,
            lastSyncAt: runtime.indexer.stats.lastSyncAt ? new Date(runtime.indexer.stats.lastSyncAt).toISOString() : null,
          },
        });
      }),
    );
  }

  /* ---------------- space / tree ---------------- */

  api.get(
    '/space',
    asyncHandler(async (_req, res) => {
      const snap = await runtime.content.scan(spaceId).catch(() => null);
      res.json({
        space: {
          name: space?.name ?? '',
          description: space?.description ?? '',
          icon: space?.icon ?? '',
          defaultDocument: space?.default_document ?? 'README.md',
          docs: snap?.docs.filter((d) => !d.meta.hidden).length ?? 0,
          updatedAt: snap?.docs.reduce<string | null>((acc, d) => (!acc || d.meta.updatedAt > acc ? d.meta.updatedAt : acc), null) ?? null,
          git: { enabled: Boolean(space?.git.enabled), lastSuccess: runtime.git.status(spaceId)[0]?.lastSuccess ?? null },
        },
      });
    }),
  );

  api.get(
    '/tree',
    asyncHandler(async (_req, res) => {
      const { tree, docs, warnings } = await runtime.content.tree(spaceId);
      // Flag documents/folders that contain Mermaid diagrams so the sidebar can
      // pick the right glyph (folder / file / flowchart / mindmap).
      const enrich = (node: (typeof tree)[number]): { diagram: boolean; mindmap: boolean } => {
        if (node.type === 'doc') {
          const flags = runtime.index.diagramFlags(spaceId, node.path);
          node.hasDiagram = flags.hasDiagram;
          node.hasMindmap = flags.hasMindmap;
          return { diagram: flags.hasDiagram, mindmap: flags.hasMindmap };
        }
        let diagram = false;
        let mindmap = false;
        for (const child of node.children ?? []) {
          const flags = enrich(child);
          diagram = diagram || flags.diagram;
          mindmap = mindmap || flags.mindmap;
        }
        node.hasDiagram = diagram;
        node.hasMindmap = mindmap;
        return { diagram, mindmap };
      };
      for (const node of tree) enrich(node);
      res.json({
        space: { name: space?.name ?? '', description: space?.description ?? '', defaultDocument: space?.default_document ?? 'README.md' },
        tree,
        docs: docs.filter((d) => !d.meta.hidden).map((d) => ({ path: d.rel, title: d.meta.title, updatedAt: d.meta.updatedAt, draft: d.meta.draft })),
        warnings,
      });
    }),
  );

  api.get(
    '/recent',
    asyncHandler(async (req, res) => {
      if (!runtime.config.app.home.show_recent) throw notFound();
      const limit = parseIntParam(req.query.limit, runtime.config.app.home.recent_limit, 1, 50);
      const recent = await runtime.content.recent(limit, [spaceId]);
      res.json({ recent });
    }),
  );

  if (runtime.config.api.tags_enabled) {
    api.get(
      '/tags',
      asyncHandler(async (req, res) => {
        const { tag, category } = req.query;
        if (tag !== undefined && category !== undefined) throw badRequest('choose tag or category');
        const name = tag ?? category;
        if (name !== undefined && (typeof name !== 'string' || !name.trim())) throw badRequest('invalid topic');
        res.json(await runtime.content.topics(spaceId, name === undefined ? undefined : {
          kind: tag !== undefined ? 'tag' : 'category', name,
        }));
      }),
    );
  }

  /* ---------------- documents ---------------- */

  api.get(
    '/docs/*path',
    asyncHandler(async (req, res) => {
      const rel = normalizeDocPath(req.params.path, req);
      if (!rel) throw badRequest('document path is required');
      const result = await guarded(() => runtime.content.doc(spaceId, rel));
      const doc = result.doc;
      const etag = `"topics-${Math.round(doc.mtimeMs).toString(36)}-${doc.size.toString(36)}"`;
      if (matchesEtag(req, etag)) {
        res.status(304).end();
        return;
      }
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'no-cache');
      res.json({
        doc: {
          path: rel,
          title: doc.meta.title,
          description: doc.meta.description,
          tags: doc.meta.tags,
          category: browseCategory(doc.meta),
          updatedAt: doc.meta.updatedAt,
          createdAt: doc.meta.createdAt,
          draft: doc.meta.draft,
          html: doc.rendered.html,
          toc: doc.rendered.toc,
          links: doc.rendered.links.slice(0, 200),
          frontmatter: publicFrontMatter(doc.frontmatter),
          warnings: doc.warnings,
          source: { git: Boolean(space?.git.enabled), mtime: new Date(doc.mtimeMs).toISOString() },
        },
        breadcrumbs: result.breadcrumbs,
        prev: result.prev,
        next: result.next,
        related: result.related,
        position: { index: result.index, total: result.total },
      });
    }),
  );

  api.get(
    '/attachments/*path',
    asyncHandler(async (req, res) => {
      const rel = normalizeDocPath(req.params.path, req);
      if (!rel) throw badRequest('attachment path is required');
      const file = await guarded(() => runtime.content.attachment(spaceId, rel));
      const etag = `"${Math.round(file.mtimeMs).toString(36)}-${file.size.toString(36)}"`;
      if (matchesEtag(req, etag)) {
        res.status(304).end();
        return;
      }
      res.setHeader('ETag', etag);
      res.setHeader('Content-Type', mimeFor(file.abs));
      res.setHeader('Content-Length', String(file.size));
      res.setHeader('Cache-Control', `public, max-age=${runtime.config.performance.static_cache_seconds}`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (file.ext === '.svg') {
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
        res.setHeader('Content-Disposition', 'inline');
      }
      runtime.content.createReadStream(file.abs).pipe(res);
    }),
  );

  /* ---------------- search ---------------- */

  api.get(
    '/search',
    asyncHandler(async (req, res) => {
      if (!runtime.config.search.enabled) throw notFound('search is disabled');
      const q = stringParam(req.query.q, 500);
      if (!q) throw badRequest('query parameter "q" is required');
      if (q.length < runtime.config.search.min_query_length) {
        res.json({ query: q, terms: [], total: 0, took: 0, partial: false, hits: [] });
        return;
      }
      const limit = parseIntParam(req.query.limit, runtime.config.search.result_limit, 1, runtime.config.api.max_results);
      const offset = parseIntParam(req.query.offset, 0, 0, 10_000);
      const sortParam = stringParam(req.query.sort, 16);
      const sort = ['relevance', 'updated', 'title'].includes(sortParam) ? (sortParam as 'relevance' | 'updated' | 'title') : undefined;
      const result = runtime.index.query(q, { limit, offset, sort });
      if (runtime.config.logging.search_log) {
        runtime.logger.info('search', { qLength: q.length, hits: result.total, took: result.took });
      }
      res.json(result);
    }),
  );

  /* ---------------- agent ---------------- */

  api.get(
    '/agent/health',
    asyncHandler(async (_req, res) => {
      if (!runtime.config.agent.enabled) {
        res.json({ enabled: false, available: false, provider: runtime.config.agent.provider, version: null, reason: 'agent disabled' });
        return;
      }
      const detection = await runtime.agent.health();
      res.json({ enabled: true, ...(detection ?? { available: false, provider: runtime.config.agent.provider, version: null, reason: 'not checked' }) });
    }),
  );

  api.post(
    '/agent/ask',
    asyncHandler(async (req, res) => {
      if (!runtime.config.agent.enabled) {
        res.status(200).json({
          status: 'disabled',
          answer: null,
          citations: [],
          usedDocuments: [],
          fallback: runtime.config.search.enabled ? runtime.index.query(String(req.body?.question ?? ''), { limit: 10 }) : null,
          message: '智能检索未启用（服务端配置 agent.enabled=false）',
          model: null,
          took: 0,
          cached: false,
        });
        return;
      }
      let question: string;
      try {
        question = sanitizeQuestion(req.body?.question);
      } catch (err) {
        throw badRequest((err as Error).message);
      }
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      if (req.get('accept')?.includes('application/x-ndjson')) {
        res.set({
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-store, no-transform',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders();
        try {
          const result = await runtime.agent.ask({
            question,
            signal: controller.signal,
            onProgress: progress => {
              if (!res.destroyed && (progress.stage !== 'writing' || !res.writableNeedDrain)) res.write(JSON.stringify({ type: 'progress', progress }) + '\n');
            },
          });
          if (!res.destroyed) res.end(JSON.stringify({ type: 'result', result }) + '\n');
        } catch (err) {
          if (!res.destroyed) res.end();
          throw err;
        }
        return;
      }
      const result = await runtime.agent.ask({ question, signal: controller.signal });
      if (result.status === 'busy') throw tooManyRequests('智能检索任务已满，请稍后再试');
      res.json(result);
    }),
  );

  api.post(
    '/agent/jobs',
    asyncHandler(async (req, res) => {
      if (!runtime.config.agent.enabled) throw notFound('agent is disabled');
      let question: string;
      try {
        question = sanitizeQuestion(req.body?.question);
      } catch (err) {
        throw badRequest((err as Error).message);
      }
      const job = runtime.agent.submit({ question });
      res.status(202).json({ id: job.id, token: job.token });
    }),
  );

  api.get(
    '/agent/jobs/:id',
    asyncHandler(async (req, res) => {
      const job = runtime.agent.getJob(String(req.params.id));
      if (!job) throw notFound('job not found');
      res.json(job);
    }),
  );

  api.delete(
    '/agent/jobs/:id',
    asyncHandler(async (req: Request, res: Response) => {
      const token = stringParam(req.query.token ?? req.header('x-job-token'), 128);
      if (!token) throw badRequest('token is required to cancel a job');
      const ok = runtime.agent.cancelJob(String(req.params.id), token);
      if (!ok) throw notFound('job not found or token mismatch');
      res.status(204).end();
    }),
  );

  const base = runtime.config.app.base_path;
  const mounted = base === '/' ? prefix : `${base.replace(/\/+$/, '')}${prefix}`;
  root.use(mounted, api);
  root.use('/api', (_req, _res, next) => next(notFound('unknown API endpoint')));
  return root;
}

/** Express 5 wildcard params arrive as an array of decoded segments. */
function normalizeDocPath(param: unknown, req: Request): string {
  let raw = '';
  if (Array.isArray(param)) raw = param.map((p) => String(p)).join('/');
  else if (typeof param === 'string') raw = param;
  if (!raw) {
    const pathname = decodeURIComponentSafe(req.path);
    for (const marker of ['/docs/', '/attachments/']) {
      const idx = pathname.indexOf(marker);
      if (idx >= 0) {
        raw = pathname.slice(idx + marker.length);
        break;
      }
    }
  }
  if (raw.length > 2048) throw badRequest('path is too long');
  return raw.replace(/^\/+/, '');
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof PathError) {
      if (err.code === 'NOT_FOUND') throw notFound(err.message);
      if (err.code === 'UNKNOWN_SPACE') throw notFound(err.message);
      if (err.code === 'EXT_NOT_ALLOWED' || err.code === 'SYMLINK_ESCAPE' || err.code === 'SYMLINK_REJECTED') throw new HttpError(403, err.code, '访问被拒绝');
      if (err.code === 'TOO_LARGE') throw new HttpError(413, err.code, '文件过大');
      throw badRequest(err.message);
    }
    throw err;
  }
}

/** Bounded request concurrency so one slow call cannot exhaust the process. */
function concurrencyLimiter(max: number): express.RequestHandler {
  let active = 0;
  const queue: (() => void)[] = [];
  return (req, res, next) => {
    const start = () => {
      active += 1;
      res.on('close', () => {
        active -= 1;
        const nextQueued = queue.shift();
        if (nextQueued) nextQueued();
      });
      next();
    };
    if (active < max) start();
    else if (queue.length < max * 4) queue.push(start);
    else next(new HttpError(503, 'BUSY', '服务繁忙，请稍后重试'));
  };
}

function jsonBodyLimit(runtime: Runtime): express.RequestHandler {
  return express.json({ limit: runtime.config.server.max_request_size, type: ['application/json'] });
}

function publicFrontMatter(data: Record<string, unknown>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out[key] = String(value);
    else if (Array.isArray(value)) out[key] = value.map((v) => String(v));
  }
  return out;
}

export { clientIp };

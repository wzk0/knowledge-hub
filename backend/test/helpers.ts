/**
 * Test helpers: build a throw-away Knowledge Hub project in a temp directory
 * and start its HTTP app on an ephemeral port.
 */
import { createServer, type Server } from 'node:http';
import yaml from 'js-yaml';
import { promises as fsp, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Runtime } from '../src/app.ts';
import { silentLogger } from '../src/core/logger.ts';

export interface Fixture {
  root: string;
  configPath: string;
  runtime: Runtime;
  url: string;
  server: Server;
  close: () => Promise<void>;
}

export function tempDir(prefix = 'kh-test-'): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

export async function writeFile(file: string, content: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, content, 'utf8');
}

type Dict = Record<string, any>;

function deepMerge(base: Dict, extra: Dict): Dict {
  const out: Dict = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const current = out[key];
    if (value && typeof value === 'object' && !Array.isArray(value) && current && typeof current === 'object' && !Array.isArray(current)) {
      out[key] = deepMerge(current, value as Dict);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function baseConfigObject(): Dict {
  return {
    version: 1,
    app: { name: 'Test Hub', title: 'Test Hub', language: 'zh-CN' },
    server: { host: '127.0.0.1', port: 18080 },
    storage: { data_dir: './data' },
    space: { name: '演示空间', description: '测试知识空间', root: './knowledge/demo' },
    search: { enabled: true },
    agent: { enabled: false },
    logging: { level: 'error', console: false, file: false },
  };
}

export function baseConfig(overrides: Dict = {}): string {
  return yaml.dump(deepMerge(baseConfigObject(), overrides), { lineWidth: 200 });
}

export async function createFixture(opts: {
  config?: string;
  files?: Record<string, string>;
  env?: NodeJS.ProcessEnv;
} = {}): Promise<Fixture> {
  const root = tempDir();
  const configPath = path.join(root, 'config/config.yaml');
  await writeFile(configPath, opts.config ?? baseConfig());
  const defaultFiles: Record<string, string> = {
    'knowledge/demo/README.md': '# 演示空间\n\n欢迎使用。\n',
    'knowledge/demo/Guide/01-全文搜索.md': `---
title: Guide 全文搜索
description: 全文搜索指南
tags: [KHUB, Guide, 搜索]
category: 使用指南
---

# 全文搜索

全文搜索可以定位到包含关键词的段落。

## 常见异常

查询接口超时时先检查服务是否在线。
`,
  };
  for (const [rel, content] of Object.entries({ ...defaultFiles, ...(opts.files ?? {}) })) {
    await writeFile(path.join(root, rel), content);
  }

  const runtime = new Runtime({
    configPath,
    rootDir: root,
    env: { ...process.env, ...(opts.env ?? {}) },
    logger: silentLogger(),
  });
  await runtime.prepareContentRoots();
  await runtime.startIndex();

  const app = runtime.createApp();
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${address.port}`;

  return {
    root,
    configPath,
    runtime,
    url,
    server,
    close: async () => {
      await runtime.shutdown('test');
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fsp.rm(root, { recursive: true, force: true });
    },
  };
}

export async function json<T = any>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

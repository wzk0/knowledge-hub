#!/usr/bin/env node
/**
 * Maintenance CLI (server-side only; never exposed over HTTP).
 *
 *   node dist/cli.js config:check [--config path] [--json]
 *   node dist/cli.js index:rebuild [--space id]
 *   node dist/cli.js index:stats
 *   node dist/cli.js git:fetch [space]
 *   node dist/cli.js search "关键词" [--space id]
 *   node dist/cli.js status
 *   node dist/cli.js env:check
 *   node dist/cli.js gen:docs            # regenerate docs/CONFIG.md from schema
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { Runtime } from './app.ts';
import { ConfigError, configJsonSchema, isSecretEnvName } from './config/load.ts';
import { SearchIndex } from './search/index.ts';
import { renderConfigDocs } from './config/docs.ts';
import { BackupService } from './state/backup.ts';

interface Args {
  command: string;
  positional: string[];
  flags: Record<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const [command = 'help', ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] as string;
    if (arg.startsWith('--')) {
      const [key, value] = arg.slice(2).split('=');
      if (value !== undefined) flags[key as string] = value;
      else if (rest[i + 1] && !rest[i + 1]?.startsWith('-')) flags[key as string] = rest[++i] as string;
      else flags[key as string] = true;
    } else positional.push(arg);
  }
  return { command, positional, flags };
}

const HELP = `Knowledge Hub 运维命令（仅服务器本地执行）

  config:check            校验配置文件并打印警告
  index:rebuild [--space]  强制重建搜索索引
  index:stats             打印索引统计
  backup:now              立即创建一次备份（知识 + 配置）
  git:fetch [space]       立即抓取 Git 远端（不发往远端）
  search <keywords>       在本地执行一次搜索（调试用）
  status                  打印运行状态与索引/Git/Agent 概况
  env:check               检查配置引用的敏感环境变量是否已设置
  gen:docs                根据 schema 生成 docs/CONFIG.md
`;

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const configPath = typeof args.flags.config === 'string' ? args.flags.config : undefined;
  const rootDir = typeof args.flags.root === 'string' ? args.flags.root : undefined;

  if (args.command === 'help' || args.flags.help) {
    process.stdout.write(HELP);
    return 0;
  }

  let runtime: Runtime;
  try {
    runtime = new Runtime({ configPath, rootDir });
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`✖ ${err.message}\n`);
      for (const issue of err.issues) process.stderr.write(`  - ${issue}\n`);
      return 1;
    }
    throw err;
  }
  const { config, logger } = runtime;

  switch (args.command) {
    case 'config:check': {
      if (args.flags.json) {
        process.stdout.write(`${JSON.stringify({ ok: true, config: configJsonSchema(), warnings: runtime.loaded.warnings, unknownKeys: runtime.loaded.unknownKeys, hash: runtime.loaded.hash }, null, 2)}\n`);
      } else {
        process.stdout.write(`✔ 配置有效: ${runtime.configPath}\n`);
        process.stdout.write(`  hash: ${runtime.loaded.hash}\n`);
        process.stdout.write(`  知识空间: ${config.spaces.map((s) => `${s.id}(${s.enabled ? 'on' : 'off'})`).join(', ')}\n`);
        process.stdout.write(`  搜索: ${config.search.enabled ? 'on' : 'off'}  Agent: ${config.agent.enabled ? config.agent.provider : 'off'}  Git: ${config.git.enabled ? 'on' : 'off'}\n`);
        for (const w of runtime.loaded.warnings) process.stdout.write(`  ⚠ ${w}\n`);
        for (const k of runtime.loaded.unknownKeys) process.stdout.write(`  ⚠ 未知配置项（已忽略）: ${k}\n`);
      }
      return 0;
    }
    case 'index:rebuild': {
      const space = typeof args.flags.space === 'string' ? args.flags.space : undefined;
      if (space && !config.spaces.some((s) => s.id === space)) {
        process.stderr.write(`✖ 未知知识空间: ${space}\n`);
        return 1;
      }
      await runtime.prepareContentRoots();
      const results = space ? [await runtime.indexer.syncSpace(space, { force: true })] : await runtime.indexer.syncAll();
      await runtime.indexer.saveSnapshot();
      for (const r of results) {
        process.stdout.write(`${r.spaceId}: +${r.added} ~${r.updated} -${r.removed} (${r.durationMs}ms, errors=${r.errors.length})\n`);
        for (const e of r.errors) process.stdout.write(`  ✖ ${e.path}: ${e.error}\n`);
      }
      process.stdout.write(`索引文档: ${runtime.index.docCount}，词项: ${runtime.index.termCount}\n`);
      return 0;
    }
    case 'index:stats': {
      await runtime.indexer.loadSnapshot();
      process.stdout.write(`${JSON.stringify(runtime.indexer.stats, null, 2)}\n`);
      return 0;
    }
    case 'git:fetch': {
      const space = args.positional[0] ?? (typeof args.flags.space === 'string' ? args.flags.space : undefined);
      if (space && !config.spaces.some((s) => s.id === space)) {
        process.stderr.write(`✖ 未知知识空间: ${space}\n`);
        return 1;
      }
      await runtime.prepareContentRoots();
      const outcome = await runtime.git.syncSpace(space ?? config.spaces.find((s) => s.git.enabled)?.id ?? '', { reason: 'cli' });
      if (!outcome.spaceId) {
        process.stderr.write('✖ 没有启用 Git 的知识空间\n');
        return 1;
      }
      process.stdout.write(`${outcome.ok ? '✔' : '✖'} ${outcome.spaceId}: ${outcome.ok ? `head ${outcome.head?.slice(0, 12)} (${outcome.files} files)` : (outcome.skipped ?? outcome.error)} [${outcome.durationMs}ms]\n`);
      if (outcome.ok && config.git.update_index_after_fetch) {
        const res = await runtime.indexer.syncSpace(outcome.spaceId, { force: true });
        process.stdout.write(`  索引: +${res.added} ~${res.updated} -${res.removed}\n`);
        await runtime.indexer.saveSnapshot();
      }
      return outcome.ok ? 0 : 1;
    }
    case 'search': {
      const query = args.positional.join(' ').trim();
      if (!query) {
        process.stderr.write('✖ 用法: search <keywords>\n');
        return 1;
      }
      const restored = await runtime.indexer.loadSnapshot();
      if (!restored) await runtime.indexer.syncAll();
      const space = typeof args.flags.space === 'string' ? args.flags.space : undefined;
      const result = runtime.index.query(query, { spaceIds: space ? [space] : undefined, limit: 10 });
      process.stdout.write(`“${query}” 命中 ${result.total} 条，用时 ${result.took}ms${result.partial ? '（部分匹配）' : ''}\n`);
      for (const hit of result.hits) {
        process.stdout.write(`\n[${hit.spaceName}] ${hit.title}  (${hit.score})\n  ${hit.path}${hit.anchor ? `#${hit.anchor}` : ''}\n  ${hit.snippet.replace(/<[^>]+>/g, '')}\n`);
      }
      return 0;
    }
    case 'backup:now': {
      const backup = new BackupService(config, logger);
      const result = await backup.run('cli');
      if (result.ok) process.stdout.write(`✔ 备份完成: ${result.file} (${Math.round((result.bytes ?? 0) / 1024)}KB, 清理 ${result.removed ?? 0} 个旧备份, ${result.durationMs}ms)\n`);
      else process.stderr.write(`✖ 备份失败: ${result.error}\n`);
      return result.ok ? 0 : 1;
    }
    case 'status': {
      await runtime.prepareContentRoots();
      const restored = await runtime.indexer.loadSnapshot();
      if (!restored) await runtime.indexer.syncAll();
      process.stdout.write(`${JSON.stringify(runtime.status(), null, 2)}\n`);
      return 0;
    }
    case 'env:check': {
      const missing: string[] = [];
      for (const space of config.spaces) {
        if (space.git.enabled && space.git.auth.type === 'token' && space.git.auth.token_env) {
          if (!process.env[space.git.auth.token_env]) missing.push(`${space.git.auth.token_env} (space ${space.id})`);
        }
      }
      if (config.agent.enabled && config.agent.pi.api_key_env && !process.env[config.agent.pi.api_key_env]) {
        missing.push(`${config.agent.pi.api_key_env} (agent.pi.api_key_env)`);
      }
      const present = config.spaces.length + 1;
      if (missing.length === 0) {
        process.stdout.write(`✔ 所有引用的敏感环境变量均已设置\n`);
      } else {
        process.stdout.write(`⚠ 缺少环境变量（共扫描 ${present} 处引用）:\n`);
        for (const m of missing) process.stdout.write(`  - ${m}\n`);
        if (missing.some((m) => isSecretEnvName(m))) process.stdout.write('  提示：敏感值只通过环境变量注入，不要写入配置文件。\n');
      }
      return missing.length === 0 ? 0 : 2;
    }
    case 'gen:docs': {
      const target = typeof args.flags.out === 'string' ? args.flags.out : path.resolve(runtime.rootDir, 'docs/CONFIG-REFERENCE.md');
      const jsonTarget = path.resolve(runtime.rootDir, 'docs/config.schema.json');
      writeFileSync(target, renderConfigDocs(configJsonSchema()));
      writeFileSync(jsonTarget, `${JSON.stringify(configJsonSchema(), null, 2)}\n`);
      process.stdout.write(`✔ 已生成 ${target}\n✔ 已生成 ${jsonTarget}\n`);
      return 0;
    }
    default:
      process.stderr.write(`✖ 未知命令: ${args.command}\n\n${HELP}`);
      return 1;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`✖ ${(err as Error).message}\n`);
    if ((err as Error).stack) process.stderr.write(`${(err as Error).stack?.split('\n').slice(1, 4).join('\n')}\n`);
    process.exitCode = 1;
  });

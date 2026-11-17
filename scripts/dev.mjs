#!/usr/bin/env node
/**
 * 本地开发 / 测试环境的一键启动器。
 *
 * 用法（在仓库根执行）：
 *
 *   node scripts/dev.mjs up              建表 + 灌种子 + 起 API + 起前端（已起的跳过）
 *   node scripts/dev.mjs up --no-seed    同上，但不灌开发种子
 *   node scripts/dev.mjs up --restart    本脚本起的进程先停再起（改了 Go 代码之后用）
 *   node scripts/dev.mjs up --skip-db    跳过迁移与种子，只起服务（库已就绪时用）
 *   node scripts/dev.mjs db              只建表 / 灌种子
 *   node scripts/dev.mjs api             只起 API（后台）
 *   node scripts/dev.mjs web             只起前端（后台）
 *   node scripts/dev.mjs status          看进程与两个地址是否活着
 *   node scripts/dev.mjs stop            停掉本脚本起的进程（不动别人起的）
 *   node scripts/dev.mjs logs            看两个日志的末尾
 *   node scripts/dev.mjs admin -email you@example.com -username you -display 你的名字
 *   node scripts/dev.mjs e2e             对着已经起好的环境跑浏览器端到端
 *
 * # 为什么要它
 *
 * docs/开发环境.md 的「跑起来」是四步手工操作，每一步各有一个坑：迁移器必须在
 * backend/ 下跑（它的默认目录是 ../db/schema）；配了 DATABASE_URL 却漏了
 * VERIFICATION_SECRET 时 API 直接 panic；忘了灌种子则作品库空空；前端要另开终端。
 * 任何一步漏掉都不会报错，表现是「页面能开、登录进不去」——本地排查一次十几分钟。
 *
 * # 它不做什么
 *
 * 不装 PostgreSQL、不装 Go/Node：库在哪、怎么起是环境问题，脚本只探测并给提示
 * （docs/开发环境.md 的「数据库跑在哪」一节给了三种选法）。
 * 也不改 web/vite.config.ts 的代理目标：那是仓库配置，不是本地状态。
 *
 * # 为什么状态放 .dev/
 *
 * 日志与 pid 放 .dev/（已在 .gitignore）。放仓库外会「换个终端就找不到上一次的日志」，
 * 放仓库内又容易被 git add -A 顺手带进去——.dev/ 和 .dsh/ 一样是明确的本地目录。
 */
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

import {
  API_HEALTH_URL,
  API_PORT,
  BACKEND,
  LOG_DIR,
  ROOT,
  WEB,
  WEB_PORT,
  WEB_URL,
  alive,
  ensureSecrets,
  fail,
  hintOwner,
  httpOk,
  killTree,
  log,
  pidFile,
  pickDatabaseUrl,
  portOwner,
  readPid,
  run,
  tailLog,
} from './dev-lib.mjs';
import { stepApi, stepDb, stepWeb } from './dev-stages.mjs';

// ── 子命令 ────────────────────────────────────────────────────────────────

/**
 * 收尾回执。ownsApi / ownsWeb 说明这两个进程是不是本脚本起的：
 * 不是的话「日志在哪」这句话会把人引到空的文件上，所以那两行要改成实话。
 */
function printSummary({ ownsApi = true, ownsWeb = true } = {}) {
  log('');
  log('─'.repeat(66));
  log('前端      ' + WEB_URL + (ownsWeb ? '' : '（不是本脚本起的）'));
  log('Dev Room  ' + WEB_URL + 'dev-room      （只开发构建注册这条路由）');
  log('API       ' + API_HEALTH_URL.replace('/healthz', '') + (ownsApi ? '' : '（不是本脚本起的）'));
  log('日志      ' + (ownsApi || ownsWeb ? [ownsApi ? '.dev/logs/api.log' : '', ownsWeb ? '.dev/logs/web.log' : ''].filter(Boolean).join('  ') : '无（两个都不是本脚本起的）'));
  log('停止      node scripts/dev.mjs stop');
  log('管理员    node scripts/dev.mjs admin -email you@example.com -username you -display 你的名字');
  log('端到端    node scripts/dev.mjs e2e');
  if (API_PORT !== 8080) {
    log('');
    log('注意：API 在 ' + API_PORT + ' 上，而 web/vite.config.ts 的代理写死了 127.0.0.1:8080——');
    log('      页面上的 /api 请求会落到 8080，不是这个进程。要么把 PORT 改回 8080，要么改代理。');
  }
  log('─'.repeat(66));
}

async function commandUp(args) {
  const seed = !args.includes('--no-seed');
  const restart = args.includes('--restart');
  const env = ensureSecrets();
  // --skip-db 是给「库的 schema 已经对了、只想过一遍起服务」用的：库里对象齐全但
  // schema_migrations 账本落后时，迁移器会拒绝往下走，而这时服务其实起得来。
  const databaseUrl = args.includes('--skip-db') ? await pickDatabaseUrl(env) : await stepDb({ seed });
  const ownsApi = Boolean(await stepApi({ databaseUrl, env, restart }));
  const ownsWeb = Boolean(await stepWeb({ restart }));
  printSummary({ ownsApi, ownsWeb });
}

async function commandDb(args) {
  await stepDb({ seed: !args.includes('--no-seed') });
  log('\n库准备好了。起服务用 node scripts/dev.mjs up');
}

async function commandApi(args) {
  // 这里不试多个口：迁移没跑通就不该起 API，而 stepDb 已经把能用的口记进 .dev/db.port。
  const env = ensureSecrets();
  const databaseUrl = await pickDatabaseUrl(env);
  await stepApi({ databaseUrl, env, restart: args.includes('--restart') });
}

async function commandWeb(args) {
  await stepWeb({ restart: args.includes('--restart') });
}

function commandStop() {
  for (const [name, label] of [
    ['web', '前端'],
    ['api', 'API'],
  ]) {
    const pid = readPid(name);
    if (!pid) {
      log('[停止] ' + label + '：没有本脚本启动的进程记录');
      continue;
    }
    if (!alive(pid)) {
      log('[停止] ' + label + '：记录的进程 ' + pid + ' 已不在，清掉记录');
      rmSync(pidFile(name), { force: true });
      continue;
    }
    killTree(pid);
    rmSync(pidFile(name), { force: true });
    log('[停止] ' + label + '：已停（pid ' + pid + '）');
  }
  log('只停本脚本起的进程。另一个终端里的 go run 不在记录里，要自己停。');
}

async function commandStatus() {
  log('端口：API ' + API_PORT + '，前端 ' + WEB_PORT + '（改 PORT / WEB_PORT 可覆盖）');
  for (const [name, label, url] of [
    ['api', 'API  ', API_HEALTH_URL],
    ['web', '前端 ', WEB_URL],
  ]) {
    const pid = readPid(name);
    const ok = await httpOk(url);
    const who = alive(pid) ? '本脚本（pid ' + pid + '）' : pid ? '记录里的 pid ' + pid + ' 已不在' : '不归本脚本管';
    log('  ' + label + (ok ? ' 应答正常' : ' 没应答  ') + '  ' + url + '  ← ' + who);
    if (!ok) {
      const owner = portOwner(name === 'api' ? API_PORT : WEB_PORT);
      if (owner) log('      端口被 pid ' + owner + ' 占着：' + hintOwner(owner));
    }
  }
}

function commandLogs() {
  tailLog(path.join(LOG_DIR, 'api.log'), 40);
  log('');
  tailLog(path.join(LOG_DIR, 'web.log'), 40);
  log('');
  log('完整文件：' + path.relative(ROOT, LOG_DIR) + '/api.log、web.log');
}

async function commandAdmin(args) {
  if (!args.includes('-email')) {
    fail('要给一个邮箱：node scripts/dev.mjs admin -email you@example.com -username you -display 你的名字');
  }
  const env = ensureSecrets();
  const databaseUrl = await pickDatabaseUrl(env);
  // 账号已存在时只提权、不碰口令，所以口令不是必填；但账号不存在时要靠它建号。
  const password = process.env.ADMIN_GRANT_PASSWORD || env.ADMIN_GRANT_PASSWORD || '';
  if (!password) {
    log('[提权] 没有 ADMIN_GRANT_PASSWORD：账号已存在也能提权；账号不存在时会建号失败。');
    log('       要给口令：把 ADMIN_GRANT_PASSWORD（至少十个字符）写进 .env.local 或环境变量。');
  }
  // capture 是为了能看见 "Access is denied" 并重试一次：go run 的中间二进制可能被锁。
  run('提权', 'go', ['run', './cmd/admin-grant', ...args], {
    cwd: BACKEND,
    capture: true,
    env: { ...process.env, DATABASE_URL: databaseUrl, ADMIN_GRANT_PASSWORD: password },
  });
}

async function commandE2E(args) {
  const bin = path.join(WEB, 'node_modules', 'e2e', 'dist', 'cli', 'bin.js');
  if (!existsSync(bin)) fail('web/node_modules 里没有 e2e。先装前端依赖：cd web && npm install --no-save');

  if (!(await httpOk(API_HEALTH_URL))) fail('API 没在 ' + API_HEALTH_URL + ' 上应答。先跑 node scripts/dev.mjs up');
  if (!(await httpOk(WEB_URL))) fail('前端没在 ' + WEB_URL + ' 上应答。先跑 node scripts/dev.mjs up');

  // 闭环用例要从 API 日志里取验证码。日志只有本脚本起的 API 才有——
  // 对着别人起的 API 跑，这个路径大概率是空的，用例会以「日志里找不到验证码」失败。
  const apiLog = process.env.E2E_API_LOG || path.join(LOG_DIR, 'api.log');
  if (!alive(readPid('api')) && !process.env.E2E_API_LOG) {
    log('[e2e] 注意：' + API_PORT + ' 上的 API 不是本脚本起的，' + path.relative(ROOT, apiLog) + ' 可能没有它的输出。');
    log('      闭环用例会因此拿不到验证码——给 E2E_API_LOG 指向那个 API 的真实日志。');
  }

  const env = {
    ...process.env,
    APP_URL: process.env.APP_URL || 'http://127.0.0.1:' + WEB_PORT,
    E2E_API_LOG: apiLog,
    E2E_TELEMETRY_DISABLED: process.env.E2E_TELEMETRY_DISABLED || '1',
  };
  // 第一个参数是 e2e 自己的子命令（list / run …）就原样透传；否则默认接 run，
  // 这样 "dev.mjs e2e" 与 "dev.mjs e2e --grep 冒烟" 都符合直觉。
  const subcommands = ['list', 'run'];
  const argv = subcommands.includes(args[0]) ? args : ['run', ...args];
  // 不走 pnpm：它在 Windows 上要经一层 .ps1 shell，而本机装依赖本来就有 EPERM 问题。
  run('浏览器端到端', process.execPath, [bin, ...argv], { cwd: WEB, env });
}

const USAGE = [
  '本地开发 / 测试环境启动器',
  '',
  '  node scripts/dev.mjs up [--no-seed] [--restart] [--skip-db]',
  '                                                    建表 + 种子 + 起 API + 起前端',
  '  node scripts/dev.mjs db [--no-seed]               只建表 / 灌种子',
  '  node scripts/dev.mjs api [--restart]              只起 API',
  '  node scripts/dev.mjs web [--restart]              只起前端',
  '  node scripts/dev.mjs status                      看进程与地址',
  '  node scripts/dev.mjs stop                        停掉本脚本起的进程',
  '  node scripts/dev.mjs logs                        看日志末尾',
  '  node scripts/dev.mjs admin -email <邮箱> ...      建 / 提权第一个管理员',
  '  node scripts/dev.mjs e2e [参数]                   跑浏览器端到端',
  '',
  '环境变量（都可省略）：PORT=8080、WEB_PORT=5173、DATABASE_URL=...、',
  '  STORAGE_ROOT=backend/var/storage、MAIL_LOG_CODES=1、CSRF_MODE=log',
].join('\n');

async function main() {
  const [command = '', ...args] = process.argv.slice(2);
  switch (command) {
    case 'up':
      return commandUp(args);
    case 'db':
      return commandDb(args);
    case 'api':
      return commandApi(args);
    case 'web':
      return commandWeb(args);
    case 'stop':
      return commandStop();
    case 'status':
      return commandStatus();
    case 'logs':
      return commandLogs();
    case 'admin':
      return commandAdmin(args);
    case 'e2e':
      return commandE2E(args.filter((arg) => arg !== '--'));
    case '':
    case '-h':
    case '--help':
    case 'help':
      log(USAGE);
      return undefined;
    default:
      console.error('不认识的子命令：' + command + '\n');
      log(USAGE);
      process.exitCode = 1;
      return undefined;
  }
}

await main();
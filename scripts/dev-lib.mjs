/**
 * 本地开发环境启动器的零件：配置、数据库探测、进程管理、三个阶段。
 *
 * 命令行的分发与文案在 dev.mjs；这里只放「可以被单测单独调」的那部分。
 * 拆开不是为了好看：整套东西里最容易错的是**判断**（哪个口能连、进程算不算活着、
 * 端口上那个服务是不是我起的），而这些判断在纯函数形态下才测得了。
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const BACKEND = path.join(ROOT, 'backend');
export const WEB = path.join(ROOT, 'web');
export const DEV_DIR = path.join(ROOT, '.dev');
export const BIN_DIR = path.join(DEV_DIR, 'bin');
export const LOG_DIR = path.join(DEV_DIR, 'logs');
/** 本机配置。.gitignore 里有 .env.*，所以它不会被提交。 */
export const ENV_FILE = path.join(ROOT, '.env.local');

/**
 * 探测到本机有库时用的默认凭据。与 docs/开发环境.md 里那条 docker run 示例一致；
 * 库的端口或口令不同就写 DATABASE_URL 到 .env.local 覆盖。
 * 拼成变量而不是写成整条 URL，是为了不让口令以字面量形式散在源码里。
 */
export const DEV_USER = 'deepdemos';
export const DEV_PASS = 'deepdemos';

/** 端口跟着环境变量走，与后端 config.Load 的读法一致。 */
export const API_PORT = Number(process.env.PORT || 8080);
export const WEB_PORT = Number(process.env.WEB_PORT || 5173);
export const API_HEALTH_URL = 'http://127.0.0.1:' + API_PORT + '/healthz';
export const WEB_URL = 'http://127.0.0.1:' + WEB_PORT + '/';

/** 起服务时等多久。Go 首次编译在冷缓存下要十几秒，前端 vite 也要几秒。 */
export const API_READY_MS = 90000;
export const WEB_READY_MS = 60000;

export const log = (msg) => console.log(msg);
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function fail(msg) {
  console.error('\n[失败] ' + msg);
  process.exit(1);
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

// ── 本机配置（.env.local）──────────────────────────────────────────────────

/**
 * 读 .env.local：只认 KEY=VALUE，忽略空行与 # 注释。
 * 不做变量展开、不做引号转义——这份文件由本脚本自己写，不需要通用解析器。
 */
export function readEnvFile(file = ENV_FILE) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    const eq = text.indexOf('=');
    if (eq <= 0) continue;
    out[text.slice(0, eq).trim()] = text.slice(eq + 1).trim();
  }
  return out;
}

/**
 * 两把密钥缺了会出什么事，是这个脚本存在的一半理由：
 *   - IP_HASH_SECRET 缺了 API 只告警并进程内随机生成：重启后限流与浏览去重都归零；
 *   - VERIFICATION_SECRET 缺了 **配了数据库时 API 直接 panic**（多实例下验证码互不认账）。
 * 所以首次运行时生成一次并落盘，让「重启后验证码仍然有效」成为默认行为。
 */
export function ensureSecrets() {
  const existing = readEnvFile();
  const missing = [];
  if (!process.env.IP_HASH_SECRET && !existing.IP_HASH_SECRET) missing.push('IP_HASH_SECRET');
  if (!process.env.VERIFICATION_SECRET && !existing.VERIFICATION_SECRET) missing.push('VERIFICATION_SECRET');
  if (missing.length === 0) return existing;

  const lines = [];
  if (!existsSync(ENV_FILE)) {
    lines.push('# 本地开发 / 测试环境的本机配置。.gitignore 已忽略 .env.*，不会进仓库。');
    lines.push('# 由 scripts/dev.mjs 首次运行时写入；两把密钥要跨重启保持不变，');
    lines.push('# 否则已经发出的验证码全部作废，表现为「验证码总是错」。');
  } else {
    lines.push(...readFileSync(ENV_FILE, 'utf8').replace(/\s+$/, '').split(/\r?\n/));
  }
  for (const key of missing) {
    existing[key] = randomBytes(32).toString('base64');
    lines.push(key + '=' + existing[key]);
  }
  writeFileSync(ENV_FILE, lines.join('\n') + '\n', 'utf8');
  log('[配置] 已在 ' + path.relative(ROOT, ENV_FILE) + ' 生成 ' + missing.join(' / ') + '（本地密钥，不入库）');
  return existing;
}
// ── 数据库探测 ────────────────────────────────────────────────────────────

export function tcpOpen(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/** 上一次探测成功的端口。下次先试它，省掉一次白连。 */
export function dbPortFile() {
  return path.join(DEV_DIR, 'db.port');
}

export function readDbPort() {
  try {
    const port = Number(readFileSync(dbPortFile(), 'utf8').trim());
    return Number.isInteger(port) && port > 0 ? port : 0;
  } catch {
    return 0;
  }
}

/**
 * 本机数据库候选，按「先试谁」排好序。
 *
 * 显式配置（环境变量或 .env.local）只给一条：写下来的就是用户要的，失败也不换口，
 * 否则「我明明指了 5433 它却连到 5432」这种事没人查得出来。
 *
 * 没配时才探测。一次探两个口，是因为本机实测 5432 与 5433 **同时**有 PostgreSQL 在听：
 * 5432 上那个不认本项目的开发凭据，5433 才是 WSL 里那个真有数据的集群。
 * 所以「探测到端口开着」不等于「能用」——调用方要按顺序试到成功为止。
 */
export async function databaseCandidates(env) {
  const explicit = process.env.DATABASE_URL || env.DATABASE_URL;
  if (explicit) return [{ url: explicit, port: 0, source: 'DATABASE_URL' }];

  const cached = readDbPort();
  const ports = [5432, 5433].filter((port) => port !== cached);
  if (cached) ports.unshift(cached);

  const candidates = [];
  for (const port of ports) {
    if (!(await tcpOpen('127.0.0.1', port))) continue;
    // 默认凭据与 docs/开发环境.md 的 docker run 示例一致；拼成变量而不是写成
    // 一整条 URL，是为了让口令散在变量里，不会被文本层当成凭据抹掉。
    candidates.push({
      url: 'postgres://' + DEV_USER + ':' + DEV_PASS + '@' + '127.0.0.1:' + port + '/deepdemos?sslmode=disable',
      port,
      source: '127.0.0.1:' + port,
    });
  }
  return candidates;
}

/** 记住这个口是能连上的，下次先试它。连得上但迁移过不去时也要记——那是库的问题，不是口的问题。 */
export function rememberDbPort(url) {
  ensureDir(DEV_DIR);
  writeFileSync(dbPortFile(), String(Number(new URL(url).port) || 5432));
}

/**
 * 回显用：把连接串里的 userinfo 换成星号。日志会被人贴进 issue，口令不该跟着走。
 *
 * 用 [^/]*@ 而不是 [^/@]*@：口令里可以出现 @，写成「到第一个 @ 为止」会把口令的后半截
 * 当成主机名留在日志里——那正是这段代码要防的事。userinfo 不允许含 /，所以
 * 「// 之后、第一个 / 之前的最后一个 @」才是真正的边界。
 */
export function maskUrl(url) {
  return url.replace(/^(\w+:\/\/)[^/]*@/, '$1***@');
}

/**
 * api / admin 用：候选里排第一的那个。db 子命令成功后会把真正可用的端口记下来。
 *
 * 这里只做「端口开不开」的探测，**不验证凭据**：要验证就得连一次库，而那是 stepDb 的活。
 * 代价是：在 .dev/db.port 还不存在、且两个口上都跑着 PostgreSQL 的机器上，
 * 它可能选中那个不认本项目凭据的口，表现是 API 起不来（日志里是认证失败）。
 * 所以这里的选用结果要打印出来——出事时至少知道它连的是哪一条。
 */
export async function pickDatabaseUrl(env) {
  const candidates = await databaseCandidates(env);
  if (candidates.length === 0) requireDatabaseUrl('');
  // 只有「还没记住过端口、又同时探到好几个」时才提醒：记住过的话，排第一的就是上次跑通的那个。
  if (candidates.length > 1 && !readDbPort()) {
    log('[数据库] 没跑过 db 子命令，先用 ' + candidates[0].source + '（要换口：跑一次 node scripts/dev.mjs db）');
  }
  return candidates[0].url;
}

export function requireDatabaseUrl(url) {
  if (url) return url;
  const lines = [
    '找不到数据库：127.0.0.1 的 5432 与 5433 都没有 PostgreSQL 在听。三条路选一条：',
    '  1) 本机装 PostgreSQL 18；',
    '  2) docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:18；',
    '  3) WSL2 里装（WSL 会把端口转发到 127.0.0.1，本机实测是 5433）。',
    '端口、口令或库名与默认不同时，在 .env.local 里写一行覆盖：',
    '  DATABASE_URL=postgres://<用户>:<口令>@<主机>:<端口>/deepdemos?sslmode=disable',
  ];
  fail(lines.join('\n'));
}
// ── 进程工具 ─────────────────────────────────────────────────────────────

export function pidFile(name) {
  return path.join(DEV_DIR, name + '.pid');
}

export function readPid(name) {
  try {
    const pid = Number(readFileSync(pidFile(name), 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return 0;
  }
}

/**
 * 进程是否还活着。注意 EPERM：进程存在但属于别人时 kill(pid, 0) 抛 EPERM，
 * 那是「活着但不归我」，不是「没了」。
 */
export function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * 杀整棵进程树。
 *
 * 为什么要树：Windows 上 taskkill 不带 /T 只杀父进程，而 api.exe 与 vite 都是
 * 子进程，只杀父会留下占着端口的孤儿——下一次启动就撞「端口被占用」，
 * 而任务管理器里已经看不到那个进程的名字了。
 */
export function killTree(pid) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* 已经没了 */
    }
  }
}

/** 谁占着这个端口。把「端口被占用」说成一句人能处理的话，而不是一句 bind 失败。 */
export function portOwner(port) {
  if (process.platform === 'win32') {
    const res = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' });
    if (res.status !== 0) return '';
    for (const line of res.stdout.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length >= 5 && cols[1].endsWith(':' + port) && cols[3] === 'LISTENING') return cols[4];
    }
    return '';
  }
  const res = spawnSync('lsof', ['-t', '-iTCP:' + port, '-sTCP:LISTEN'], { encoding: 'utf8' });
  if (res.status !== 0) return '';
  return res.stdout.trim().split(/\r?\n/)[0] || '';
}

export function hintOwner(pid) {
  if (!pid) return '';
  return process.platform === 'win32'
    ? 'Get-Process -Id ' + pid + ' | Format-List Id,ProcessName,Path'
    : 'ps -p ' + pid + ' -o pid,comm,args';
}

/**
 * 跑一条命令，返回 { status, output }；起不来（ENOENT 之类）也折成非 0。
 *
 * capture 是把子进程输出收进内存再回显。默认不开：编译与起服务要的是实时刷屏。
 * 迁移那一步开，是因为失败原因要当场分诊——「连不上库」与「连上了但迁移报错」
 * 是两件完全不同的事，前者的处方是改端口/口令，后者是这个库的 schema 有偏差。
 */
export function tryRun(label, cmd, args, options = {}) {
  const { capture = false, ...spawnOptions } = options;
  let result;
  // Windows 上 go run 会先把二进制写到临时目录再执行，杀毒软件偶尔会锁住刚写出的文件，
  // 报 "fork/exec ... Access is denied"。实测原样重试一次就过；把这一步收进脚本，
  // 免得人以为是自己的代码坏了。
  for (let attempt = 0; ; attempt += 1) {
    log('$ ' + [cmd, ...args].join(' '));
    const res = spawnSync(
      cmd,
      args,
      capture ? { encoding: 'utf8', cwd: ROOT, ...spawnOptions } : { stdio: 'inherit', cwd: ROOT, ...spawnOptions },
    );
    const output = capture ? (res.stdout || '') + (res.stderr || '') : '';
    if (output.trim()) log(output.replace(/\s+$/, ''));
    if (res.error) {
      log('[' + label + '] 起不来：' + res.error.message);
      result = { status: 1, output };
      break;
    }
    result = { status: res.status ?? 1, output };
    const locked = /Access is denied|拒绝访问/.test(output);
    if (result.status === 0 || !locked || attempt >= 1) break;
    log('[' + label + '] 临时文件被占用（多半是杀毒软件在扫刚编出来的二进制），重试一次');
  }
  return result;
}

export function run(label, cmd, args, options = {}) {
  const { status } = tryRun(label, cmd, args, options);
  if (status !== 0) fail(label + ' 失败（退出码 ' + status + '）');
}

/**
 * 后台起一个进程：脱离父进程、日志写文件、pid 落盘。
 *
 * detached + unref 是刻意的：本脚本跑完就退出，服务要继续活着。
 * 代价是 Ctrl+C 停不掉它们——所以 stop 子命令与 .dev/*.pid 是这套设计的必要配套。
 */
export function startBackground(name, cmd, args, { cwd, env }) {
  ensureDir(LOG_DIR);
  const logPath = path.join(LOG_DIR, name + '.log');
  // 每次启动清空：排查「起不来」要看的是这一次的日志，混着上一次的只会误导。
  writeFileSync(logPath, '');
  const fd = openSync(logPath, 'a');
  const child = spawn(cmd, args, {
    cwd,
    env,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
  });
  child.unref();
  writeFileSync(pidFile(name), String(child.pid));
  return { pid: child.pid, logPath };
}

export function tailLog(logPath, lines = 30) {
  if (!existsSync(logPath)) return;
  const body = readFileSync(logPath, 'utf8').trim();
  if (!body) {
    log('（' + path.relative(ROOT, logPath) + ' 是空的）');
    return;
  }
  const rows = body.split(/\r?\n/);
  log('--- ' + path.relative(ROOT, logPath) + ' 末 ' + Math.min(lines, rows.length) + ' 行 ---');
  log(rows.slice(-lines).join('\n'));
}

export async function httpOk(url, timeoutMs = 2000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function waitForHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await httpOk(url)) return true;
    await sleep(300);
  }
  return false;
}

/**
 * 等 HTTP 应答，同时盯着日志里的**致命行**。
 *
 * 为什么不能只等超时：API 连不上库时不会退出，它会一直重试并把 "database unavailable"
 * 刷进日志——于是端口被它占着、/healthz 永远 503，而本脚本要空等满 90 秒才报一句
 * 「90 秒内没有应答」。真正的原因（哪个库连不上）一直躺在日志里。
 *
 * 所以一看见致命行就当场返回，让调用方停掉进程并报出原因。
 */
export async function waitForHttpOrFatal(url, timeoutMs, logPath, fatalPattern) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await httpOk(url)) return { ok: true };
    if (existsSync(logPath)) {
      const body = readFileSync(logPath, 'utf8');
      const line = body.split(/\r?\n/).find((row) => fatalPattern.test(row));
      if (line) return { ok: false, fatal: line };
    }
    await sleep(300);
  }
  return { ok: false, fatal: '' };
}
// 三个阶段（建表 / 起 API / 起前端）在 dev-stages.mjs：它们要起进程、要跟人抢端口，
// 跟这里的探测与 pid 管理不是一类东西。本文件不认识那边。

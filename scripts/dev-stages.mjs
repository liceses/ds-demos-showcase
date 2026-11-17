/**
 * 三个阶段：建表灌种子、起 API、起前端。
 *
 * 从 dev-lib.mjs 拆出来是因为它一个文件就 600 行——而这三个函数正是「会起进程、会写日志、
 * 会跟人抢端口」的那部分，读它时不该被数据库探测与 pid 管理隔开。
 * 依赖方向是单向的：dev-stages → dev-lib，dev-lib 不认识这里。
 */
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

import {
  API_HEALTH_URL,
  API_PORT,
  API_READY_MS,
  BACKEND,
  BIN_DIR,
  ROOT,
  WEB,
  WEB_PORT,
  WEB_READY_MS,
  WEB_URL,
  alive,
  databaseCandidates,
  ensureDir,
  ensureSecrets,
  fail,
  hintOwner,
  httpOk,
  killTree,
  log,
  maskUrl,
  pidFile,
  portOwner,
  pickDatabaseUrl,
  readPid,
  rememberDbPort,
  requireDatabaseUrl,
  run,
  sleep,
  startBackground,
  tailLog,
  tryRun,
  waitForHttp,
  waitForHttpOrFatal,
} from './dev-lib.mjs';

// ── 三个阶段 ──────────────────────────────────────────────────────────────

/**
 * 建表并（可选）灌种子，返回真正可用的 DATABASE_URL。
 *
 * 要按顺序试候选口：本机 5432 与 5433 同时有 PostgreSQL 在听，5432 那个不认本项目的
 * 凭据。只探「端口开不开」就下结论的话，表现是迁移动手就 SASL 认证失败，
 * 而人看到的是「有库啊为什么连不上」。
 */
export async function stepDb({ seed }) {
  const env = ensureSecrets();
  const candidates = await databaseCandidates(env);
  if (candidates.length === 0) requireDatabaseUrl('');

  log('\n== 1/3 建表与迁移 ==');
  let databaseUrl = '';
  for (const candidate of candidates) {
    if (candidate.port) log('[数据库] 试 ' + candidate.source);
    // 迁移器的默认目录是 ../db/schema 与 ../db/migrations，**必须在 backend/ 下跑**。
    const { status, output } = tryRun('建表 / 迁移', 'go', ['run', './cmd/migrate', 'up'], {
      cwd: BACKEND,
      capture: true,
      env: { ...process.env, DATABASE_URL: candidate.url },
    });
    if (status === 0) {
      databaseUrl = candidate.url;
      break;
    }
    // 连不上 -> 换下一个口。连上了但迁移报错 -> 换个口也一样，直接停在这里报清楚。
    if (!/连接数据库失败|failed to connect/.test(output)) {
      // 先把这个口记下来：它是能连的，--skip-db / api 子命令还要用它。
      rememberDbPort(candidate.url);
      fail(
        '迁移在 ' + candidate.source + ' 上失败了，但这个库是连得上的——换端口解决不了。\n' +
          '  这是 schema 与 db/schema + db/migrations 对不上：对象在、账本不在\n' +
          '  （常见成因是手工迁过一半、或者从别的分支迁过）。按需要挑一条：\n' +
          '    1) 库里的 schema 已经是新的，只是本脚本的迁移这步过不去\n' +
          '       → node scripts/dev.mjs up --skip-db（跳过迁移，直接起服务）；\n' +
          '    2) 想要一个与仓库一致的干净库\n' +
          '       → 按 docs/开发环境.md「把库推倒重来」一节重建。\n' +
          '  脚本不会替你 drop 库：那里面可能有你想留的数据。',
      );
    }
    if (candidates.length > 1) log('[数据库] ' + candidate.source + ' 连不上，换下一个口');
  }

  if (!databaseUrl) {
    // 显式配置只给一条候选，此时「都连不上」是句废话：要说清是**你写的那一条**连不上。
    const who =
      candidates.length === 1 && candidates[0].source === 'DATABASE_URL'
        ? 'DATABASE_URL 指向的库连不上：' + maskUrl(candidates[0].url)
        : '候选的数据库都连不上（' + candidates.map((item) => item.source).join('、') + '）';
    fail(
      who +
        '\n' +
        '  口令 / 库名 / 端口对不上时，在 .env.local 里写一行 DATABASE_URL=... 覆盖（格式见 docs/开发环境.md）；' +
        '\n  或者删掉那一行，让脚本回到「探测 127.0.0.1 的 5432 / 5433」。',
    );
  }
  if (candidates.length > 1 || candidates[0].port) {
    rememberDbPort(databaseUrl);
    log('[数据库] 用 ' + maskUrl(databaseUrl) + '（记在 .dev/db.port，下次先试它）');
  }

  if (!seed) {
    log('（跳过种子：加了 --no-seed）');
    return databaseUrl;
  }
  log('\n== 2/3 灌开发种子（幂等，可反复跑） ==');
  run('灌开发种子', 'go', ['run', './cmd/migrate', 'seed'], {
    cwd: BACKEND,
    capture: true,
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
  return databaseUrl;
}

export function apiEnvironment(databaseUrl, env) {
  return {
    ...process.env,
    DATABASE_URL: databaseUrl,
    PORT: String(API_PORT),
    IP_HASH_SECRET: process.env.IP_HASH_SECRET || env.IP_HASH_SECRET || '',
    VERIFICATION_SECRET: process.env.VERIFICATION_SECRET || env.VERIFICATION_SECRET || '',
    // 本地默认把验证码打进日志：闭环 e2e 只能从日志里读码（库里存的是 HMAC 哈希）。
    // 生产必须为 0——验证码进日志等于给能看日志的人一条登录通道。
    MAIL_LOG_CODES: process.env.MAIL_LOG_CODES || env.MAIL_LOG_CODES || '1',
    CSRF_MODE: process.env.CSRF_MODE || env.CSRF_MODE || 'log',
    // 写绝对路径：后端默认是 ./var/storage（相对 cwd），换一种起法就会把作品
    // 写到另一个目录里，表现是「刚投的稿预览 404」。
    STORAGE_ROOT: path.resolve(
      ROOT,
      process.env.STORAGE_ROOT || env.STORAGE_ROOT || path.join('backend', 'var', 'storage'),
    ),
  };
}

export async function stepApi({ databaseUrl, env, restart }) {
  const pid = readPid('api');
  if (!restart && alive(pid) && (await httpOk(API_HEALTH_URL))) {
    log('[API] 已经在跑（本脚本起的，pid ' + pid + '）：' + API_HEALTH_URL);
    return pid;
  }
  if (alive(pid)) {
    log('[API] 停掉上一次的进程 ' + pid);
    killTree(pid);
    rmSync(pidFile('api'), { force: true });
    await sleep(600);
  }
  // 端口上有东西应答、但不是本脚本起的：不接管、也不杀。
  // 杀了可能正中别人正在用的环境；不接管则可能连的是旧代码——所以明确说出来。
  if (await httpOk(API_HEALTH_URL)) {
    const owner = portOwner(API_PORT);
    log('[API] 注意：' + API_PORT + ' 上已经有一个 API 在应答，但它不是本脚本起的' + (owner ? '（pid ' + owner + '）' : ''));
    log('      跳过启动。它若跑的是旧代码，先停掉它再重跑本命令。');
    return 0;
  }
  const owner = portOwner(API_PORT);
  if (owner) {
    fail(
      '端口 ' + API_PORT + ' 被进程 ' + owner + ' 占着，而且它不应答 /healthz（可能是半死的进程）。\n' +
        '  先看一眼它是什么：' + hintOwner(owner) + '\n' +
        '  确认可以停再停。本脚本不会替你杀别人的进程。',
    );
  }

  log('\n== 2/3 起 API ==');
  ensureDir(BIN_DIR);
  const bin = path.join(BIN_DIR, process.platform === 'win32' ? 'api.exe' : 'api');
  // 先 go build 再跑，而不是 go run：go run 把信号转给子进程，Windows 上关不干净；
  // 而「改代码 → 重启」是本脚本最常见的用法，编译产物复用也更快。
  run('编译 API', 'go', ['build', '-o', bin, './cmd/api'], { cwd: BACKEND });

  const started = startBackground('api', bin, [], { cwd: BACKEND, env: apiEnvironment(databaseUrl, env) });
  // "database unavailable" 是关键：连不上库时 API 不退出，只是永远 503。
  const ready = await waitForHttpOrFatal(API_HEALTH_URL, API_READY_MS, started.logPath, /database unavailable/);
  if (!ready.ok) {
    killTree(started.pid);
    rmSync(pidFile('api'), { force: true });
    if (ready.fatal) {
      // 日志是 JSON 行，err 字段里的引号带着反斜杠；原样打出来人读着像坏掉了。
      const reason = ready.fatal
        .replace(/^.*"err":/, '')
        .replace(/^\s*"/, '')
        .replace(/"?\}?\s*$/, '')
        .replace(/\\"/g, '"');
      fail(
        'API 起得来，但连不上库（进程已停掉，不然它会一直占着 ' + API_PORT + ' 刷同一个错）。\n' +
          '  连的是：' + maskUrl(databaseUrl) + '\n' +
          '  报错是：' + reason + '\n' +
          '  处置：换一条连接串写进 .env.local 的 DATABASE_URL；或删掉那一行让脚本重新探测。',
      );
    }
    tailLog(started.logPath, 40);
    fail('API 在 ' + API_READY_MS / 1000 + ' 秒内没有应答 ' + API_HEALTH_URL + '（日志见上）');
  }
  log('[API] 起来了：' + API_HEALTH_URL + '（pid ' + started.pid + '）');
  return started.pid;
}

export async function stepWeb({ restart }) {
  const pid = readPid('web');
  if (!restart && alive(pid) && (await httpOk(WEB_URL))) {
    log('[前端] 已经在跑（本脚本起的，pid ' + pid + '）：' + WEB_URL);
    return pid;
  }
  if (alive(pid)) {
    log('[前端] 停掉上一次的进程 ' + pid);
    killTree(pid);
    rmSync(pidFile('web'), { force: true });
    await sleep(400);
  }
  if (await httpOk(WEB_URL)) {
    const owner = portOwner(WEB_PORT);
    log('[前端] 注意：' + WEB_PORT + ' 上已经有一个前端在应答，但它不是本脚本起的' + (owner ? '（pid ' + owner + '）' : ''));
    log('      跳过启动。');
    return 0;
  }
  const owner = portOwner(WEB_PORT);
  if (owner) {
    fail(
      '端口 ' + WEB_PORT + ' 被进程 ' + owner + ' 占着，而且它不应答 HTTP。\n' +
        '  先看一眼它是什么：' + hintOwner(owner) + '\n' +
        '  换个口也可以：把 WEB_PORT 设成 6080 再重跑（docs/开发环境.md 提到 5173 可能落在 Windows 的保留端口段里）。',
    );
  }

  log('\n== 3/3 起前端 ==');
  const vite = path.join(WEB, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!existsSync(vite)) {
    fail(
      'web/node_modules 里没有 vite。先装依赖：\n' +
        '  cd web && npm install --no-save\n' +
        '  （本机 pnpm 导入会报 ERR_PNPM_EPERM，绕法见 docs/开发环境.md）',
    );
  }
  // 直接跑 vite 的 bin，不走 npx / pnpm：两者在 Windows 上都要经过一层 shell，
  // 多一层就多一层杀不干净的风险，而这些进程是要被 stop 子命令管住的。
  const started = startBackground(
    'web',
    process.execPath,
    [vite, '--host', '127.0.0.1', '--port', String(WEB_PORT), '--strictPort'],
    { cwd: WEB, env: process.env },
  );
  if (!(await waitForHttp(WEB_URL, WEB_READY_MS))) {
    tailLog(started.logPath, 40);
    fail('前端在 ' + WEB_READY_MS / 1000 + ' 秒内没有应答 ' + WEB_URL + '（日志见上）');
  }
  log('[前端] 起来了：' + WEB_URL + '（pid ' + started.pid + '）');
  return started.pid;
}
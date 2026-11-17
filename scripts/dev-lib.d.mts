// scripts/dev-lib.mjs 的类型声明。
//
// 为什么要写它：scripts/ 是纯 JS（node --test 直接跑，没有构建步骤），而仓库用
// tsc 做类型检查。常量和函数全部显式标注，比让编辑器从 .mjs 猜要可靠——
// 猜不出来时跳转定义会失效，tsc 也会退化成 any。
export declare const ROOT: string;
export declare const BACKEND: string;
export declare const WEB: string;
export declare const DEV_DIR: string;
export declare const BIN_DIR: string;
export declare const LOG_DIR: string;
export declare const ENV_FILE: string;
export declare const DEV_USER: string;
export declare const DEV_PASS: string;
export declare const API_PORT: number;
export declare const WEB_PORT: number;
export declare const API_HEALTH_URL: string;
export declare const WEB_URL: string;
export declare const API_READY_MS: number;
export declare const WEB_READY_MS: number;

export interface DbCandidate {
  /** 完整连接串。日志里回显前必须过 maskUrl。 */
  url: string;
  /** 显式配置（DATABASE_URL）时为 0——它不是探测出来的。 */
  port: number;
  /** 给人看的来源，如 "127.0.0.1:5433" 或 "DATABASE_URL"。 */
  source: string;
}

export interface RunResult {
  status: number;
  /** capture=true 时的子进程输出；否则为空串。 */
  output: string;
}

export declare const log: (msg: string) => void;
export declare const sleep: (ms: number) => Promise<void>;
export declare const fail: (msg: string) => never;
export declare const ensureDir: (dir: string) => string;
export declare const readEnvFile: (file?: string) => Record<string, string>;
export declare const ensureSecrets: () => Record<string, string>;
export declare const tcpOpen: (host: string, port: number, timeoutMs?: number) => Promise<boolean>;
export declare const dbPortFile: () => string;
export declare const readDbPort: () => number;
export declare const databaseCandidates: (env: Record<string, string>) => Promise<DbCandidate[]>;
export declare const rememberDbPort: (url: string) => void;
export declare const maskUrl: (url: string) => string;
export declare const pickDatabaseUrl: (env: Record<string, string>) => Promise<string>;
export declare const requireDatabaseUrl: (url: string) => string;
export declare const pidFile: (name: string) => string;
export declare const readPid: (name: string) => number;
export declare const alive: (pid: number) => boolean;
export declare const killTree: (pid: number) => void;
export declare const portOwner: (port: number) => string;
export declare const hintOwner: (pid: string | number) => string;
export declare const tryRun: (
  label: string,
  cmd: string,
  args: string[],
  options?: { capture?: boolean; cwd?: string; env?: Record<string, string | undefined> },
) => RunResult;
export declare const run: (
  label: string,
  cmd: string,
  args: string[],
  options?: { capture?: boolean; cwd?: string; env?: Record<string, string | undefined> },
) => void;
export declare const startBackground: (
  name: string,
  cmd: string,
  args: string[],
  options: { cwd: string; env: Record<string, string | undefined> },
) => { pid: number; logPath: string };
export declare const tailLog: (logPath: string, lines?: number) => void;
export declare const httpOk: (url: string, timeoutMs?: number) => Promise<boolean>;
export declare const waitForHttp: (url: string, timeoutMs: number) => Promise<boolean>;
export declare const stepDb: (options: { seed: boolean }) => Promise<string>;
export declare const apiEnvironment: (
  databaseUrl: string,
  env: Record<string, string>,
) => Record<string, string | undefined>;
export declare const stepApi: (options: {
  databaseUrl: string;
  env: Record<string, string>;
  restart: boolean;
}) => Promise<number>;
export declare const stepWeb: (options: { restart: boolean }) => Promise<number>;

// scripts/dev-stages.mjs 的类型声明。三个阶段要起进程，返回值是 pid（0 = 没起，用的是别人起的）。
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

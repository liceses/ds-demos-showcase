# demo-kit —— 本地验收环境（一键起 / 一条命令验）

这套脚本原来放在 `.dsh/demo-kit/`（agent 的本地目录，不入库）。2026-11-18 搬进仓库：
它不只是「省得每次手工拼环境」的启动器，也是「这一批改动怎么手动验」的可复现说明。

验的是 dev 上 **#419 → #447** 的模型指代实现，加上 **#465 / #468** 撤掉的两处行为。

## 一、双击就能起（Windows）

双击仓库根目录的 `start-demo.bat`，它会：

1. 用**当前检出**的代码（默认；要看 `origin/dev` 那批验收环境时用 `-Ref origin/dev`，
   它会建 detached worktree 到 `%TEMP%\demo-kit-run\src`）。worktree 里不重复装依赖，
   `web/node_modules` 用 Junction 借当前检出。
2. 重建库 `deepem_verify`（`-KeepData` 可跳过），跑基线 + 31 条迁移，灌开发种子。
3. 用 `cmd/admin-grant` 建两个账号——口令由真代码做 argon2 哈希，
   不是往库里手写一串哈希。
4. 写夹具：合并链 A→B→C、双挂别名、两个版本、两行出处、三件已发布作品（含 blob 与清单哈希）。
5. 编 `api.exe`，起三个进程：目录夹具 8100、后端 8080、前端 5173。
6. 等它们真的应答（`/healthz`、`/`、`/catalog.json` 都 200）才算成功，然后打开浏览器。

想停：双击 `stop-demo.bat`（只停本脚本起的进程，别人起在这几个端口上的不动）。

`start-demo.bat` 也认动作与参数，直接透传给 `env.ps1`：

    start-demo.bat status
    start-demo.bat db
    start-demo.bat -KeepData
    start-demo.bat -Ref origin/dev

只给 `-` 开头的参数时，动作按 `up` 跑。自动跑不想停住：先 `set DEMO_KIT_NO_PAUSE=1`。

## 二、命令行

前提：PowerShell 7（`pwsh`）。在仓库根目录或任意目录执行都行。

    pwsh -File scripts/demo-kit/env.ps1 up
    pwsh -File scripts/demo-kit/env.ps1 status
    pwsh -File scripts/demo-kit/env.ps1 stop
    pwsh -File scripts/demo-kit/env.ps1 db

| 命令 | 干什么 |
| --- | --- |
| `env.ps1 status` | 端口是谁占的、三个服务是否 200、库迁移到第几版、库里几件作品 |
| `env.ps1 stop` | 停掉本脚本起的进程（按 pids.json + 命令行特征认，别人的不动） |
| `env.ps1 db` | 只重建库（迁移 + 种子 + 账号 + 夹具），不起进程 |

| 参数 | 含义 |
| --- | --- |
| `-Ref <提交或分支>` | 另建 detached worktree（`%TEMP%\demo-kit-run\src`）；验收那批用 `-Ref origin/dev` |
| `-Current` | 用当前检出（默认行为；为兼容旧命令保留） |
| `-Src <目录>` | 直接用一个已存在的检出 |
| `-Fetch` | 先 `git fetch --prune origin`（worktree 模式） |
| `-Refresh` | 已建过 worktree 时，把它切到 `-Ref` 的最新提交 |
| `-KeepData` | 不重建库，只补迁移与夹具 |
| `-NoBuild` | 不重编后端，直接用上次的 `api.exe` |

**端口被占时会停下来**，并打印是谁占的（pid、进程名、可执行文件路径），然后以退出码 1 结束。
这一点是刻意的：`scripts/dev.mjs` 遇到同样的情况只打一句「注意」就跳过启动、退出码 0，
于是你以为起来了，其实打开的是旧环境（2026-11-18 就踩过一次）。
换端口也行：`$env:PORT=6080; $env:WEB_PORT=6173; pwsh -File scripts/demo-kit/env.ps1 up`。

## 三、源码默认是当前检出

双击 / 不带参数跑 `up` 时，编的是**当前检出的代码**——你改哪份就编哪份。
要验 `origin/dev` 上那批模型指代实现（#419–#469，31 条迁移），用 `-Ref origin/dev`
另建 detached worktree。

**当前检出没有这批迁移时**（比如 `refactor/migrate-run` 只有 27 条），脚本只跳过验收夹具：
迁移、种子、账号、编后端、起三个进程照常做——站点本身可用；`verify.ps1` 会当场说明
「库里没有夹具」并退出 1，而不是让 11 条检查逐条 FAIL 成「好像功能全坏了」。

## 四、配置（仓库里不写本机路径）

| 项 | 查找顺序 | 默认 |
| --- | --- | --- |
| `psql` | `DEMO_KIT_PSQL`（环境变量或 `.env.local`）→ `PATH` 上的 `psql` | 没有默认；找不到就报错并给三条路 |
| 库凭据 | `DATABASE_URL`（环境变量或 `.env.local`）→ `scripts/dev-lib.mjs` 的 `DEV_USER` / `DEV_PASS` | 探测 `127.0.0.1` 的 5432 / 5433 |
| 库名 | `DEMO_KIT_DB` | `deepem_verify`（脚本会 DROP 它，所以必须与开发库分开） |
| 端口 | `PORT` / `WEB_PORT` / `CATALOG_PORT` | 8080 / 5173 / 8100 |
| 运行目录 | `%TEMP%\demo-kit-run` | 日志、pid、编译产物、blob |

`psql` 的路径只写在本机 `.env.local`（已 gitignore），不写进仓库；换一台机器时按上面三条路配一次。
`DATABASE_URL` 里只取凭据 / 主机 / 端口，**库名会被换成 `DEMO_KIT_DB`**。

两把密钥（`IP_HASH_SECRET` / `VERIFICATION_SECRET`）缺了会由 `env.ps1` 生成一次并写进
`.env.local`——与 `scripts/dev.mjs` 读同一个文件、同一套格式。缺 `VERIFICATION_SECRET` 且配了库时
API 会直接 panic，所以这一步不能省。

## 五、三个地址与两个账号

| 用途 | 地址 |
| --- | --- |
| 站点（前端） | http://127.0.0.1:5173 |
| 接口（后端） | http://127.0.0.1:8080 |
| 目录夹具（假的 models.dev） | http://127.0.0.1:8100/catalog.json |

| 谁 | 登录名 | 口令 | 能干什么 |
| --- | --- | --- | --- |
| 作者 | `author@demo.local` 或 `demo-author` | `demo-kit-pass` | 投稿、看自己的作品 |
| 管理员 | `admin@demo.local` 或 `demo-admin` | `demo-kit-pass` | 审核、发布、同步目录、导入模型 |

口令只写在 `scripts/demo-kit/demo-accounts.psd1` 一处，`env.ps1`（建号）与
`verify.ps1`（登录）读同一份。它是本地演示口令，不是密钥：两个账号只存在于本机的一次性验收库。
两个账号都已验证邮箱、状态 active，直接登录即可，不用走验证码。

**注意**：`admin-grant` 对已存在的账号只提权、不改口令。改了 `demo-accounts.psd1` 又用
`-KeepData` 时旧账号登不上——要么去掉 `-KeepData` 重建库，要么先用旧口令。

## 六、跑一遍接口级检查

    pwsh -File scripts/demo-kit/verify.ps1            # 打印 PASS / FAIL / SKIP 表
    pwsh -File scripts/demo-kit/verify.ps1 -Clean     # 顺手删掉这一轮建的验收草稿

登录两个账号，逐条打接口；有 FAIL 时退出码 1。脚本会真的往库里写草稿
（标题以「验收」开头），这是验收的一部分，不是副作用。

| id | 对应改动 | 验的行为 | 预期 |
| --- | --- | --- | --- |
| v0 | — | 三个服务都在 | 后端 / 夹具 / 前端都 200 |
| v1 | #468 | 声明目录里没有的模型名 | 400，正文点名没认出来的名字 |
| v2 | #445 4d | 作品详情带出「用的是哪一版」 | `demo-fee2d167` 显示 `1017 版` |
| v3 | #445 4d | 端点地址里带凭据 | 400，且正文不回显口令 |
| v4 | #445 4d | 同一端点连报两次 | `model_offerings` 仍只有 1 行 |
| v5 | #465 | 连投 6 条待审作品 | 全部 201（撤上限前第 6 条是 429） |
| v6 | #420 | 两个并发同名投稿 | 都 201，slug 不撞（第二个带后缀） |
| v7 | #419 | 别名同时挂两个模型 | 取 id 较小的那个，别名原样带出 |
| v8 | #446 #447 | 合并链 A→B→C | 声明仍是 A，归宿一路跟到 C；B 的归宿也是 C；C 自己为空 |
| v9 | #421 | 目录同步连跑两次 | 第二次 `skipped=true` |
| v10 | #449 | 版本表的复合外键 | 把别的模型的版本 id 挂上来会被拒 |

2026-11-18 在 `deepem_kit` 与 `deepem_verify` 两个库上各跑过一遍：**PASS 11 · FAIL 0 · SKIP 0**。
搬进仓库后用默认 `origin/dev` 又跑了一遍。

## 七、与 scripts/dev.mjs 的关系

两套环境，**别同时开**（都占 8080 / 5173）：

| | `scripts/dev.mjs` | demo-kit |
| --- | --- | --- |
| 库 | 开发库（种子 30 件） | 独立库 `deepem_verify`（会被重建） |
| 夹具 | 无 | 合并链 / 别名 / 版本 / 三件已发布作品 |
| 目录服务 | 无 | 假的 models.dev :8100 |
| 端口被占 | 打一句「注意」跳过启动，退出 0 | 停下列出占用者，退出 1 |

## 八、重置与排障

    pwsh -File scripts/demo-kit/env.ps1 db      # 只重建库（幂等，跑两遍同一个库）
    pwsh -File scripts/demo-kit/env.ps1 up      # 重建库 + 重启服务

日志与 pid 都在 `%TEMP%\demo-kit-run\`：
`api.log` / `api.err.log` / `vite.log` / `catalog.log` / `pids.json`。

- 端口被占：`status` 会打印占用者的 pid、进程名与可执行文件路径；换端口或停掉它。
- 库连不上：`status` 会说是哪个端口、哪条连接串；在 `.env.local` 里写 `DATABASE_URL=` 覆盖。
- 找不到 psql：装 PostgreSQL 客户端，或把 `psql.exe` 放进 `PATH`，或在 `.env.local` 写
  `DEMO_KIT_PSQL=<完整路径>`。

## 九、已知边界

1. **默认编当前检出**；验收环境用 `-Ref origin/dev`（worktree 在 `%TEMP%\demo-kit-run\src`）。
2. worktree 里的 `web/node_modules` 是 Junction，指向当前检出的那份；当前检出没装依赖就会失败。
3. 当前检出模式下，vite 的命令行里没有 `demo-kit-run`，`stop` 靠 `pids.json` 认它；
   如果 pids.json 被删了，`stop` 只能停掉 api 与目录夹具，vite 要手工 `taskkill`
   （`status` 会告诉你端口的占用者是谁）。
4. 夹具写的是这批迁移之后的数据库形状；当前检出缺这批迁移时脚本会**跳过夹具**（不是失败）。
5. 模型页的「来源分布」读的是 `demo_models`，不是 `model_offerings`——端点上报的版本信息
   目前只在作品详情里体现。
6. `pinning='rolling'` 还没有写入方；包体积超限（DEMO-003）仍是直接 413，没有转管理员审批。

## 十、从 .dsh 搬过来时改了什么

- 删掉了本机绝对路径：`psql` 改为 `DEMO_KIT_PSQL` / `PATH`，仓库路径改为按脚本位置推导。
- 库凭据改为**单一出处**（`scripts/dev-lib.mjs` 的 `DEV_USER` / `DEV_PASS`），不再抄第二份。
- 两把密钥改为读 / 补写 `.env.local`（与 `scripts/dev.mjs` 同一套读法），不再写死在脚本里。
- 账号口令改为可复现的本地演示口令，写在 `demo-accounts.psd1`。
- 源码默认改为**当前检出**；`-Ref origin/dev` 另建 worktree（验收那批），`-Src` 用现成检出。
- 加了根目录的 `start-demo.bat` / `stop-demo.bat`（CRLF，双击即用）。

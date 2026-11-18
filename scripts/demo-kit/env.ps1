#requires -Version 7
<#
  demo-kit / env.ps1 —— 一键把本地验收环境拉起来（建库 / 编后端 / 起三个进程）

  为什么要有它：这套环境需要一个编译好的后端、五个环境变量、一个假的目录服务、
  一个前端 dev server，还要连对一个已经迁到最新版的库。手动拼一次十几分钟；而且最
  容易踩的坑是「端口上已经有别人的进程」——scripts/dev-stages.mjs 遇到这种情况只打
  一句「注意」就跳过启动、退出码 0，于是你打开的其实是旧环境（2026-11-18 发生过一次）。
  这个脚本在端口被占时直接停下并说清楚是谁占的。

  用法（仓库根目录或任意目录都行）：
      pwsh -File scripts/demo-kit/env.ps1 up        建库 + 迁移 + 账号夹具 + 编后端 + 起三个进程
      pwsh -File scripts/demo-kit/env.ps1 status    端口 / 库 / 迁移号 / 三个服务的应答
      pwsh -File scripts/demo-kit/env.ps1 stop      停掉本脚本起的进程（别人的不动）
      pwsh -File scripts/demo-kit/env.ps1 db        只重建库（迁移 + 账号 + 夹具）

  源码从哪来（默认编当前检出）：
      默认            —— 当前检出的代码：你改哪份就编哪份。
      -Ref <提交>     —— 另建 detached worktree 到 %TEMP%\demo-kit-run\src。
                         验收 #419–#469 那批用 -Ref origin/dev。
      -Current        —— 显式说「用当前检出」，等价于默认；为兼容旧命令保留。
      -Src D:\path    —— 直接用一个已存在的检出。

  可选参数：
      -Ref <提交或分支>   给了才建 worktree；验收那批用 -Ref origin/dev
      -Src <目录>         用现成的检出
      -Current            用当前检出（默认行为；为兼容保留）
      -Fetch              先 git fetch --prune origin（只在 -Ref 模式下生效）
      -Refresh            已建过 worktree 时把它切到 -Ref 的最新提交
      -KeepData           不重建库，只补迁移与夹具
      -NoBuild            不重编后端，直接用上次的 api.exe

  前置与配置（psql 在哪、库凭据从哪来、换端口）见同目录 README.md。
#>
param(
    [Parameter(Position = 0)]
    [ValidateSet('up', 'status', 'stop', 'db')]
    [string]$Action = 'status',
    [string]$Ref = '',
    [string]$Src = '',
    [switch]$Current,
    [switch]$Fetch,
    [switch]$Refresh,
    [switch]$KeepData,
    [switch]$NoBuild
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

if ($Current -and $Ref) { throw '-Current 与 -Ref 不能同时用：默认就是当前检出，要建 worktree 就去掉 -Current。' }

# ---------- 进程 ----------
function Read-Pids {
    if (-not (Test-Path -LiteralPath $PidFile)) { return @{} }
    try { return (Get-Content -LiteralPath $PidFile -Raw | ConvertFrom-Json -AsHashtable) } catch { return @{} }
}

function Alive($ProcessId) {
    if (-not $ProcessId) { return $false }
    return [bool](Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)
}

function Stop-Tree($ProcessId) {
    if (-not $ProcessId) { return }
    & taskkill /PID $ProcessId /T /F 2>&1 | Out-Null
}

# 「本脚本起的进程」不能只靠 pids.json：up 跑两次时第二份会把记录覆盖掉，
# 第一份仍在端口上（2026-11-18 真的踩到了——于是 stop 说「已经不在了」，端口却还被占着）。
# 这里按命令行兜底：本脚本起的进程一定带着 RunDir 或 demo-kit 的路径。
# 边界：默认源码是当前检出时，vite 的命令行里没有 demo-kit-run，只能靠 pids.json 认；
# 认不出就不杀——端口被占会在启动前被 Port-Owner 挡住并报出是谁，比误杀别人的 dev server 强。
function Find-OurProcesses {
    $needles = @($RunDir, (Join-Path $Kit 'catalog-server.mjs'))
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $cmd = $_.CommandLine
        if (-not $cmd) { return $false }
        if ($_.ProcessId -eq $PID) { return $false }
        foreach ($n in $needles) { if ($cmd.Contains($n)) { return $true } }
        return $false
    }
    return @($procs | Select-Object -ExpandProperty ProcessId)
}

function Http-Code([string]$Url) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 4 -Uri $Url -ErrorAction Stop
        return [int]$r.StatusCode
    } catch {
        if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
        return 0
    }
}

function Port-Owner([int]$Port) {
    $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $c) { return 0 }
    return [int]$c.OwningProcess
}

function Describe-Owner([int]$ProcessId) {
    if (-not $ProcessId) { return '空' }
    $proc = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if (-not $proc) { return "pid $ProcessId（已退出）" }
    $path = try { $proc.Path } catch { '' }
    if ($path) { return "pid $ProcessId（$($proc.ProcessName)）$path" }
    return "pid $ProcessId（$($proc.ProcessName)）"
}

function Wait-Http([string]$Url, [int]$Seconds = 60, [int]$Want = 200) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        if ((Http-Code $Url) -eq $Want) { return $true }
        Start-Sleep -Milliseconds 400
    }
    return $false
}

function Invoke-Git {
    param([string]$InRepo, [string[]]$GitArgs)
    $gitExe = Require-Tool 'git'
    $r = Run-Capture $gitExe (@('-C', $InRepo) + $GitArgs)
    if ($r.Code -ne 0) { throw ('git ' + ($GitArgs -join ' ') + ' 失败：' + ($r.Out + $r.Err).Trim()) }
    return $r.Out.Trim()
}

# ---------- 源码 ----------
function Ensure-Src {
    if ($Src) {
        if (-not (Test-Path -LiteralPath (Join-Path $Src 'backend/go.mod'))) { throw "-Src 指向的不是这个仓库：$Src" }
        $script:SrcDir = (Resolve-Path -LiteralPath $Src).Path
        Say "· 用现成的检出 $script:SrcDir" 'DarkGray'
        Link-NodeModules
        return
    }

    if (-not $Ref) {
        # 默认就是当前检出。验收夹具要的那批迁移不在当前分支时，Invoke-Db 会跳过夹具，
        # 而不是让整次 up 失败（由 Test-AcceptanceSchema 判定）。
        if ($Fetch -or $Refresh) { Say '  -Fetch / -Refresh 只在 -Ref 模式下有用，本次忽略' 'Yellow' }
        $script:SrcDir = $Repo
        Say "· 用当前检出 $Repo" 'Gray'
        Link-NodeModules
        return
    }

    Require-Tool 'git' | Out-Null
    if ($Fetch) { Say '· git fetch --prune origin' 'DarkGray'; Invoke-Git -InRepo $Repo -GitArgs @('fetch', '--prune', 'origin') | Out-Null }

    $haveRef = $true
    try { Invoke-Git -InRepo $Repo -GitArgs @('rev-parse', '--verify', '--quiet', ($Ref + '^{commit}')) | Out-Null } catch { $haveRef = $false }
    if (-not $haveRef) {
        Say "  本地没有 $Ref，先 fetch" 'Yellow'
        Invoke-Git -InRepo $Repo -GitArgs @('fetch', '--prune', 'origin') | Out-Null
    }
    $commit = Invoke-Git -InRepo $Repo -GitArgs @('rev-parse', ($Ref + '^{commit}'))
    $short = $commit.Substring(0, 7)

    if (Test-Path -LiteralPath (Join-Path $SrcDir '.git')) {
        $current = Invoke-Git -InRepo $SrcDir -GitArgs @('rev-parse', 'HEAD')
        if ($Refresh -and $current -ne $commit) {
            Say "· 把 $SrcDir 切到 $Ref（$short）" 'DarkGray'
            Invoke-Git -InRepo $SrcDir -GitArgs @('checkout', '--detach', '--force', $commit) | Out-Null
        } else {
            Say "· 复用 $SrcDir（$($current.Substring(0, 7))）" 'DarkGray'
        }
    } else {
        Say "· 建 worktree $SrcDir ← $Ref（$short）" 'DarkGray'
        if (Test-Path -LiteralPath $SrcDir) { Remove-Item -LiteralPath $SrcDir -Recurse -Force }
        Invoke-Git -InRepo $Repo -GitArgs @('worktree', 'prune') | Out-Null
        Invoke-Git -InRepo $Repo -GitArgs @('worktree', 'add', '--detach', $SrcDir, $commit) | Out-Null
    }

    Link-NodeModules
}

# -Ref 模式的 worktree 里不装依赖：把当前检出的 web/node_modules 用 Junction 借过去。
# 默认源码就是当前检出时，link 与 target 是同一个路径，这个函数直接返回。
function Link-NodeModules {
    $link = Join-Path $SrcDir 'web/node_modules'
    $target = Join-Path $Repo 'web/node_modules'
    if (Test-Path -LiteralPath $link) { return }
    if (-not (Test-Path -LiteralPath $target)) { throw "缺 $target —— 先在 web/ 里装依赖（pnpm install 或 npm install）" }
    $parent = Split-Path -Parent $link
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    $cmdExe = Join-Path $env:SystemRoot 'System32/cmd.exe'
    if (-not (Test-Path -LiteralPath $cmdExe)) { $cmdExe = 'cmd.exe' }
    $r = Run-Capture $cmdExe @('/c', 'mklink', '/J', $link, $target)
    if ($r.Code -ne 0) { throw ('建 Junction 失败：' + ($r.Out + $r.Err).Trim()) }
    Say "  Junction：$link → $target" 'DarkGray'
}

function Show-Src([string]$InDir = '') {
    if (-not $InDir) { $InDir = $SrcDir }
    $head = Invoke-Git -InRepo $InDir -GitArgs @('rev-parse', '--short', 'HEAD')
    $subject = Invoke-Git -InRepo $InDir -GitArgs @('log', '-1', '--pretty=%s')
    $mig = Get-ChildItem -LiteralPath (Join-Path $InDir 'db/migrations') -Filter '*.sql' -ErrorAction SilentlyContinue
    Say "  源码 $InDir @ $head（$(@($mig).Count) 个迁移）" 'Gray'
    Say "  $subject" 'DarkGray'
}

# 验收夹具写的是 #419–#469 之后才有的列。当前检出没有这批迁移时，别把整次 up 拖垮：
# 只跳过夹具，站点照常起来。判据用 information_schema 而不是数迁移条数——迁移号会漂，
# 列名是这批留下的、可判的痕迹。
function Test-AcceptanceSchema {
    $sql = "select count(*) from information_schema.columns where table_schema = 'public' and (" +
           "(table_name = 'model_offerings' and column_name = 'checkpoint_id') or " +
           "(table_name = 'models' and column_name = 'merged_into_id') or " +
           "(table_name = 'demo_revision_models' and column_name = 'checkpoint_id'))"
    return ((Psql-Scalar $sql) -eq '3')
}

# ---------- 建库 ----------
function Invoke-Db {
    $adminUrl = Get-AdminDbUrl
    $kitUrl = Get-KitDbUrl

    $exists = Psql-Scalar "select 1 from pg_database where datname='$DbName'" $adminUrl
    if (-not $KeepData) {
        Say "· 重建库 $DbName（-KeepData 可跳过）" 'DarkGray'
        if ($exists -eq '1') {
            Psql-Scalar "select pg_terminate_backend(pid) from pg_stat_activity where datname='$DbName' and pid <> pg_backend_pid()" $adminUrl | Out-Null
            Psql-Scalar "drop database if exists $DbName" $adminUrl | Out-Null
        }
        Psql-Scalar "create database $DbName" $adminUrl | Out-Null
    } elseif ($exists -ne '1') {
        Say "· 建库 $DbName" 'DarkGray'
        Psql-Scalar "create database $DbName" $adminUrl | Out-Null
    }

    Build-Migrate
    $env:DATABASE_URL = $kitUrl
    $schema = Join-Path $SrcDir 'db/schema'
    $migrations = Join-Path $SrcDir 'db/migrations'
    $seeds = Join-Path $SrcDir 'db/seeds'
    $commonArgs = @('-schema', $schema, '-migrations', $migrations, '-seeds', $seeds)

    Say '· 跑迁移' 'DarkGray'
    $r = Run-Capture $MigrateBin ($commonArgs + @('up'))
    if ($r.Code -ne 0) { throw ('迁移失败：' + ($r.Out + $r.Err).Trim()) }
    $version = Psql-Scalar 'select max(version) from schema_migrations'
    Say "  迁移到 $version" 'DarkGray'

    Say '· 灌开发种子（30 件作品，幂等）' 'DarkGray'
    $r = Run-Capture $MigrateBin ($commonArgs + @('seed'))
    if ($r.Code -ne 0) { throw ('种子失败：' + ($r.Out + $r.Err).Trim()) }

    Say '· 建两个验收账号' 'DarkGray'
    Grant-Accounts

    if (Test-AcceptanceSchema) {
        Put-FixtureBlob

        Say '· 写夹具（合并链 / 别名 / 版本 / 三件已发布作品）' 'DarkGray'
        $blob = Get-FileHash -LiteralPath (Join-Path $Kit 'sample.html') -Algorithm SHA256
        $blobHex = $blob.Hash.ToLowerInvariant()
        $manifest = Get-ManifestHash 'index.html' $blobHex
        $r = Invoke-Psql -Url $kitUrl -SqlArgs @('-w', '-v', 'ON_ERROR_STOP=1',
            '-v', ("blob=" + $blobHex), '-v', ("manifest=" + $manifest),
            '-f', (Join-Path $Kit 'fixtures.sql'))
        if ($r.Code -ne 0) { throw ('夹具失败：' + $r.Err.Trim()) }
    } else {
        Say '· 跳过验收夹具：这个库还没有 #419–#469 带来的列' 'Yellow'
        Say '  当前检出没有这批迁移（27 条基线之后的那几条）。验收环境：pwsh -File scripts/demo-kit/env.ps1 up -Ref origin/dev' 'Yellow'
    }


    $accounts = Psql-Scalar 'select count(*) from accounts'
    $models   = Psql-Scalar 'select count(*) from models'
    $demos    = Psql-Scalar 'select count(*) from demos'
    $works    = Psql-Scalar "select count(*) from demos where slug like 'demo-%'"
    Say "  库 $DbName：迁移 $version · 账号 $accounts · 模型 $models · 作品 $demos（其中演示 $works）" 'Gray'
}

# 夹具里的三件作品共用一个 blob：把 sample.html 的字节放到内容地址该在的位置。
# 不做这一步，详情页能打开但预览与下载是 404。
function Put-FixtureBlob {
    $sample = Join-Path $Kit 'sample.html'
    $hash = (Get-FileHash -LiteralPath $sample -Algorithm SHA256).Hash.ToLowerInvariant()
    $dest = Join-Path $StoreRoot ('blobs/' + $hash.Substring(0, 2) + '/' + $hash)
    $dir = Split-Path -Parent $dest
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Copy-Item -LiteralPath $sample -Destination $dest -Force
    Say "  blob：$hash（sample.html 的字节）" 'DarkGray'
}

# 清单哈希 = sha256(按 path 升序的 "path" NUL "blob_sha256" NL 拼接)，见
# backend/internal/domain/demo/manifest.go:20。这里重算一遍，是为了让夹具与真代码同一条口径；
# 算错的话详情页不会报错，只会显示「清单对不上」之类的坏数据。
function Get-ManifestHash([string]$RelPath, [string]$BlobHex) {
    $text = $RelPath + [char]0 + $BlobHex + [char]10
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
        return ([System.BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').ToLowerInvariant()
    } finally { $sha.Dispose() }
}

# ---------- 编两个二进制 ----------
function Invoke-Go([string[]]$GoArgs) {
    $go = Require-Tool 'go'
    $r = Run-Capture $go $GoArgs (Join-Path $SrcDir 'backend')
    if ($r.Code -ne 0) { throw ('go ' + ($GoArgs -join ' ') + ' 失败：' + ($r.Out + $r.Err).Trim()) }
}

function Build-Migrate {
    Say '· 编迁移器与建号命令' 'DarkGray'
    Invoke-Go @('build', '-o', $MigrateBin, './cmd/migrate')
    Invoke-Go @('build', '-o', $GrantBin, './cmd/admin-grant')
}

function Build-Api {
    Say "· 编后端 → $ApiBin" 'DarkGray'
    Invoke-Go @('build', '-o', $ApiBin, './cmd/api')
}

# ---------- 账号 ----------
# 账号与口令只写在 demo-accounts.psd1 一处，verify.ps1 读同一份。
# 建号走 cmd/admin-grant 而不是往库里手写 INSERT：口令哈希（argon2id）与 users 投影行
# 都由真代码生成，夹具不去模仿它——手写哈希既容易写错，也会在下一次改参数时静默失效。
function Grant-Accounts {
    $accounts = Get-Accounts
    $env:DATABASE_URL = (Get-KitDbUrl)
    foreach ($key in @('Author', 'Admin')) {
        $a = $accounts[$key]
        $env:ADMIN_GRANT_PASSWORD = $a.Password
        $r = Run-Capture $GrantBin @('-email', $a.Email, '-role', $a.Role, '-username', $a.Username, '-display', $a.Display) (Join-Path $SrcDir 'backend')
        if ($r.Code -ne 0) { throw ('建号失败（' + $a.Email + '）：' + ($r.Out + $r.Err).Trim()) }
        Say ("  " + $a.Username + "（" + $a.Email + "，" + $a.Role + "）") 'DarkGray'
    }
    Remove-Item Env:ADMIN_GRANT_PASSWORD -ErrorAction SilentlyContinue
}

# ---------- 起进程 ----------
function Start-All {
    New-Item -ItemType Directory -Force -Path $StoreRoot | Out-Null

    # 上一份还在就先把它们停掉：直接再起一份会撞端口，而 Start-Process 起的进程
    # 绑不上端口时会立刻退出，于是 pids.json 记下一批已死的 pid，端口却仍被旧进程占着。
    if ((Test-Path -LiteralPath $PidFile) -or (@(Find-OurProcesses).Count -gt 0)) {
        Say '· 上一份还在跑，先停掉' 'DarkGray'
        Stop-All
    }

    $pids = Read-Pids
    $blocked = @()
    foreach ($item in @(
        @{ Name = 'catalog'; Port = $CatalogPort },
        @{ Name = 'api';     Port = $ApiPort },
        @{ Name = 'vite';    Port = $WebPort }
    )) {
        $owner = Port-Owner $item.Port
        if ($owner -eq 0) { continue }
        $mine = $pids[$item.Name]
        if ($mine -and [int]$mine -eq $owner) { continue }
        $blocked += "  $($item.Name) 要用 $($item.Port)，但上面是 $(Describe-Owner $owner)"
    }
    if ($blocked.Count -gt 0) {
        Say '' 'Gray'
        Say '端口被占，先停下（不会像 scripts/dev.mjs 那样静默跳过，那样会打开旧环境）：' 'Red'
        $blocked | ForEach-Object { Say $_ 'Red' }
        Say '' 'Gray'
        Say '  要么停掉它们：pwsh -File scripts/demo-kit/env.ps1 stop（别人的进程用 taskkill /PID <pid> /T /F）' 'Yellow'
        Say '  要么换端口：$env:PORT=6080; $env:WEB_PORT=6173; pwsh -File scripts/demo-kit/env.ps1 up' 'Yellow'
        exit 1
    }

    if ($NoBuild) {
        if (-not (Test-Path -LiteralPath $ApiBin)) { throw "-NoBuild 但 $ApiBin 不存在" }
    } else { Build-Api }

    # 后端的环境变量：Start-Process 继承当前进程的环境
    $secrets = Get-Secrets
    $env:DATABASE_URL = (Get-KitDbUrl)
    $env:STORAGE_ROOT = $StoreRoot
    $env:MODEL_CATALOG_URL = $CatalogUrl
    $env:MAIL_LOG_CODES = '1'
    $env:CSRF_MODE = 'log'
    $env:PORT = $ApiPort
    $env:VERIFICATION_SECRET = $secrets['VERIFICATION_SECRET']
    $env:IP_HASH_SECRET = $secrets['IP_HASH_SECRET']

    $nodeExe = Require-Tool 'node'
    $log = { param($name) Join-Path $RunDir ($name + '.log') }
    $logErr = { param($name) Join-Path $RunDir ($name + '.err.log') }

    Say "· 起目录夹具 :$CatalogPort" 'DarkGray'
    $catalog = Start-Process -FilePath $nodeExe -WorkingDirectory $Kit -PassThru -WindowStyle Hidden -RedirectStandardOutput (& $log 'catalog') -RedirectStandardError (& $logErr 'catalog') -ArgumentList (Join-ArgLine @((Join-Path $Kit 'catalog-server.mjs'), (Join-Path $Kit 'catalog.json'), [string]$CatalogPort))

    Say "· 起后端 :$ApiPort" 'DarkGray'
    $api = Start-Process -FilePath $ApiBin -WorkingDirectory $RunDir -PassThru -WindowStyle Hidden -RedirectStandardOutput (& $log 'api') -RedirectStandardError (& $logErr 'api')

    Say "· 起前端 :$WebPort" 'DarkGray'
    $viteJs = Join-Path $SrcDir 'web/node_modules/vite/bin/vite.js'
    if (-not (Test-Path -LiteralPath $viteJs)) { throw "找不到 $viteJs —— 先在 web/ 里装依赖" }
    $vite = Start-Process -FilePath $nodeExe -WorkingDirectory (Join-Path $SrcDir 'web') -PassThru -WindowStyle Hidden -RedirectStandardOutput (& $log 'vite') -RedirectStandardError (& $logErr 'vite') -ArgumentList (Join-ArgLine @($viteJs, '--host', '127.0.0.1', '--port', [string]$WebPort))

    @{ catalog = $catalog.Id; api = $api.Id; vite = $vite.Id } | ConvertTo-Json | Set-Content -LiteralPath $PidFile -Encoding utf8

    Say '· 等它们应答' 'DarkGray'
    $okApi = Wait-Http ($ApiBase + '/healthz') 120
    $okCat = Wait-Http $CatalogUrl 60
    $okWeb = Wait-Http ($WebBase + '/') 120

    if (-not $okApi) { Say "  后端没起来，看 $RunDir\api.err.log" 'Red' }
    if (-not $okCat) { Say "  目录夹具没起来，看 $RunDir\catalog.err.log" 'Red' }
    if (-not $okWeb) { Say "  前端没起来，看 $RunDir\vite.err.log" 'Red' }
    if (-not ($okApi -and $okCat -and $okWeb)) { exit 1 }

    Say '' 'Gray'
    Say "环境就绪：$WebBase" 'Green'
    Say "  后端 $ApiBase · 目录夹具 $CatalogUrl · 库 $DbName" 'Gray'
    Say '  账号 demo-author / demo-admin（口令见 scripts/demo-kit/README.md）' 'Gray'
    Say '  验收（需要 -Ref origin/dev 起的库）：pwsh -File scripts/demo-kit/verify.ps1' 'Gray'
    Say "  日志：$RunDir" 'DarkGray'
}

# ---------- 看状态 ----------
function Show-Status {
    $pids = Read-Pids

    Say '进程' 'White'
    foreach ($item in @(
        @{ Name = 'catalog'; Port = $CatalogPort; Url = $CatalogUrl },
        @{ Name = 'api';     Port = $ApiPort;     Url = ($ApiBase + '/healthz') },
        @{ Name = 'vite';    Port = $WebPort;    Url = ($WebBase + '/') }
    )) {
        $owner = Port-Owner $item.Port
        $mine  = $pids[$item.Name]
        $code  = Http-Code $item.Url
        $tags  = @()
        if ($code -eq 200) { $tags += 'HTTP 200' } elseif ($code -eq 0) { $tags += '无应答' } else { $tags += "HTTP $code" }
        $isMine = ($owner -and $mine -and ([int]$mine -eq $owner))
        if (-not $owner) { $tags += '端口空' }
        elseif ($isMine) { $tags += "pid $owner（本脚本）" }
        else { $tags += "$(Describe-Owner $owner) —— 不是本脚本起的" }
        $color = if ($code -eq 200 -and $isMine) { 'Green' } else { 'Yellow' }
        Say ("  {0,-8} :{1,-5} {2}" -f $item.Name, $item.Port, ($tags -join ' · ')) $color
    }

    Say '' 'Gray'
    Say '库' 'White'
    try {
        $adminUrl = Get-AdminDbUrl
        $db = Psql-Scalar "select 1 from pg_database where datname='$DbName'" $adminUrl
        if ($db -ne '1') { Say "  $DbName 不存在（先跑 env.ps1 up 或 db）" 'Yellow' }
        else {
            $version = Psql-Scalar 'select max(version) from schema_migrations'
            $demos   = Psql-Scalar 'select count(*) from demos'
            $models  = Psql-Scalar 'select count(*) from models'
            $accounts = Psql-Scalar 'select count(*) from accounts'
            $endpoint = '不可读'
            try { $endpoint = Psql-Scalar "select count(*) from model_offerings where authority='endpoint'" } catch { }
            Say "  $DbName @ 127.0.0.1 · 迁移 $version · 账号 $accounts · 模型 $models · 作品 $demos · 端点上报 $endpoint" 'Gray'
        }
    } catch {
        Say "  读不到库：$($_.Exception.Message)" 'Red'
    }

    Say '' 'Gray'
    # status 不改任何东西：只按参数推断「up 会编哪份代码」，不真的去建 worktree。
    $displaySrc = if ($Src) { $Src } elseif ($Ref) { $SrcDir } else { $Repo }
    if (Test-Path -LiteralPath (Join-Path $displaySrc '.git')) {
        Show-Src -InDir $displaySrc
    } else {
        Say "源码：$displaySrc 还没有——跑 env.ps1 up 会建" 'DarkGray'
    }

    if (Test-Path -LiteralPath $RunDir) {
        Say "日志：$RunDir" 'DarkGray'
    }
}

# ---------- 停 ----------
function Stop-All {
    $pids = Read-Pids
    $targets = @()
    foreach ($name in @('vite', 'api', 'catalog')) {
        $v = $pids[$name]
        if ($v -and (Alive $v)) { $targets += [int]$v }
    }
    foreach ($extra in Find-OurProcesses) {
        if ($targets -notcontains [int]$extra) { $targets += [int]$extra }
    }

    if ($targets.Count -eq 0) {
        Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
        Say '没有在跑的本脚本进程。' 'Yellow'
        return
    }

    foreach ($procId in $targets) {
        Say ("· 停 pid " + $procId) 'DarkGray'
        Stop-Tree $procId
    }

    Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800
    Say '已停：只停本脚本起的进程，别人起在这几个端口上的不动。' 'Gray'
}

# ---------- 入口 ----------
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
Say "demo-kit · $Action   仓库 $Repo" 'Cyan'
switch ($Action) {
    'db' {
        Ensure-Src
        Show-Src
        Invoke-Db
    }
    'up' {
        Ensure-Src
        Show-Src
        Invoke-Db
        Start-All
    }
    'status' { Show-Status }
    'stop'   { Stop-All }
}

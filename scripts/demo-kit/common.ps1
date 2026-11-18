#requires -Version 7
<#
  demo-kit / common.ps1 —— env.ps1 与 verify.ps1 共用的本机配置。

  为什么单独一份：库连接、psql 在哪、端口、运行目录，两个脚本都要用。写两份就会出现
  「建号连 5433、验收连 5432」这种只有跑起来才会发现的分叉。

  这里刻意不写任何本机绝对路径（AGENTS.md 的安全红线：提交文件里不写只对一台机器成立的
  路径、用户名、安装位置）。每一样都有确定的查找顺序，缺了就报清楚缺什么：

    · psql     DEMO_KIT_PSQL（环境变量或 .env.local）→ PATH 上的 psql → 报错并给三条路；
    · 库凭据   DATABASE_URL（环境变量或 .env.local）→ 否则读 scripts/dev-lib.mjs 的
               DEV_USER / DEV_PASS（与 node scripts/dev.mjs 同一份出处，不再抄第二份）；
    · 库名     DEMO_KIT_DB（默认 deepem_verify）——必须与开发库分开，脚本才敢 DROP；
    · 端口     PORT / WEB_PORT / CATALOG_PORT（与后端 config.Load 的读法一致）；
    · 运行目录 %TEMP%\demo-kit-run：日志、pid、编译产物、blob 全在这里。
#>

$ErrorActionPreference = 'Stop'

# ---------- 位置 ----------
$script:Kit        = $PSScriptRoot
$script:Repo       = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$script:RunDir     = Join-Path $env:TEMP 'demo-kit-run'
$script:PidFile    = Join-Path $script:RunDir 'pids.json'
$script:StoreRoot  = Join-Path $script:RunDir 'storage'
$script:ApiBin     = Join-Path $script:RunDir 'api.exe'
$script:MigrateBin = Join-Path $script:RunDir 'migrate.exe'
$script:GrantBin   = Join-Path $script:RunDir 'admin-grant.exe'
# 默认源码目录只给 -Ref 模式用；env.ps1 的 Ensure-Src 会按参数改成当前检出或 -Src。
$script:SrcDir     = Join-Path $script:RunDir 'src'

# ---------- 端口与库 ----------
$script:ApiPort     = if ($env:PORT) { [int]$env:PORT } else { 8080 }
$script:WebPort     = if ($env:WEB_PORT) { [int]$env:WEB_PORT } else { 5173 }
$script:CatalogPort = if ($env:CATALOG_PORT) { [int]$env:CATALOG_PORT } else { 8100 }
$script:DbName      = if ($env:DEMO_KIT_DB) { $env:DEMO_KIT_DB } else { 'deepem_verify' }

$script:ApiBase    = 'http://127.0.0.1:' + $script:ApiPort
$script:WebBase    = 'http://127.0.0.1:' + $script:WebPort
$script:CatalogUrl = 'http://127.0.0.1:' + $script:CatalogPort + '/catalog.json'

New-Item -ItemType Directory -Force -Path $script:RunDir | Out-Null

# ---------- 小工具 ----------
function Say([string]$Text, [string]$Color = 'Gray') { Write-Host $Text -ForegroundColor $Color }

function Require-Tool([string]$Name) {
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if (-not $cmd) { throw "PATH 上找不到 $Name" }
    return $cmd.Source
}

# Start-Process 的 -ArgumentList 只做字符串拼接、不做转义：参数里有空格就自己加引号。
# 不这样做的话，仓库放在 C:\Users\Some One\... 这类路径下时，-o / -schema 后面的路径
# 会被切成两段，报出来的还是「找不到参数」这种看不出根因的话。
function Quote-Arg([string]$Value) {
    if ($Value -match '[\s"]') { return '"' + $Value.Replace('"', '\"') + '"' }
    return $Value
}

function Join-ArgLine([string[]]$Values) {
    return (($Values | ForEach-Object { Quote-Arg $_ }) -join ' ')
}

# 外部程序一律 Start-Process + 重定向：某些上下文里用 & 直接把控制台程序接到管道上
# 会拿不到输出、甚至一直挂着（2026-11-18 实测：& psql --version 必挂，Start-Process 正常）。
function Run-Capture([string]$Exe, [string[]]$RunArgs, [string]$WorkDir = '') {
    $tag = [guid]::NewGuid().ToString('N').Substring(0, 8)
    $outFile = Join-Path $script:RunDir "run-$tag.out"
    $errFile = Join-Path $script:RunDir "run-$tag.err"
    $sp = @{
        FilePath             = $Exe
        ArgumentList         = (Join-ArgLine $RunArgs)
        NoNewWindow          = $true
        PassThru             = $true
        Wait                 = $true
        RedirectStandardOutput = $outFile
        RedirectStandardError  = $errFile
    }
    if ($WorkDir) { $sp.WorkingDirectory = $WorkDir }
    $proc = Start-Process @sp
    $out = if (Test-Path -LiteralPath $outFile) { Get-Content -LiteralPath $outFile -Raw } else { '' }
    $err = if (Test-Path -LiteralPath $errFile) { Get-Content -LiteralPath $errFile -Raw } else { '' }
    Remove-Item -LiteralPath $outFile, $errFile -Force -ErrorAction SilentlyContinue
    return @{ Code = $proc.ExitCode; Out = ($out + ''); Err = ($err + '') }
}

# ---------- 本机配置（.env.local） ----------
# 读法必须与 scripts/dev-lib.mjs 的 readEnvFile 一致：只认 KEY=VALUE，忽略空行与 # 注释。
# 两处读同一份文件、同一套规则，才不会出现「node 看到 A、PowerShell 看到 B」。
function Read-LocalEnv {
    if ($null -ne $script:LocalEnv) { return $script:LocalEnv }
    $map = @{}
    $file = Join-Path $script:Repo '.env.local'
    if (Test-Path -LiteralPath $file) {
        foreach ($line in (Get-Content -LiteralPath $file)) {
            $text = $line.Trim()
            if (-not $text -or $text.StartsWith('#')) { continue }
            $eq = $text.IndexOf('=')
            if ($eq -le 0) { continue }
            $map[$text.Substring(0, $eq).Trim()] = $text.Substring($eq + 1).Trim()
        }
    }
    $script:LocalEnv = $map
    return $map
}

function Get-Setting([string]$Name) {
    $fromEnv = [Environment]::GetEnvironmentVariable($Name)
    if ($fromEnv) { return $fromEnv }
    $map = Read-LocalEnv
    if ($map.ContainsKey($Name) -and $map[$Name]) { return $map[$Name] }
    return ''
}

function Get-PsqlPath {
    if ($script:PsqlPath) { return $script:PsqlPath }
    $candidates = @()
    $configured = Get-Setting 'DEMO_KIT_PSQL'
    if ($configured) { $candidates += $configured }
    $onPath = Get-Command psql -ErrorAction SilentlyContinue
    if ($onPath) { $candidates += $onPath.Source }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) {
            $script:PsqlPath = $candidate
            return $candidate
        }
    }
    throw @"
找不到 psql。脚本不猜路径、也不替你装，三条路选一条：
  1) 把 psql.exe 放进 PATH；
  2) 设环境变量 DEMO_KIT_PSQL=<psql.exe 的完整路径>；
  3) 在 .env.local 里写一行 DEMO_KIT_PSQL=<psql.exe 的完整路径>（该文件不入库）。
"@
}

# 两把密钥缺了会出什么事，见 scripts/dev-lib.mjs:73-101：
#   IP_HASH_SECRET 缺了 → API 只告警、进程内随机生成，重启后限流与浏览去重归零；
#   VERIFICATION_SECRET 缺了且配了库 → API 直接 panic。
# 所以生成一次、写进 .env.local，之后一直用同一份。生成方式（32 字节 base64）与 node 那边一致。
function Get-Secrets {
    $map = Read-LocalEnv
    $values = @{}
    $missing = @()
    foreach ($key in @('IP_HASH_SECRET', 'VERIFICATION_SECRET')) {
        $fromEnv = [Environment]::GetEnvironmentVariable($key)
        if ($fromEnv) { $values[$key] = $fromEnv; continue }
        if ($map.ContainsKey($key) -and $map[$key]) { $values[$key] = $map[$key]; continue }
        $missing += $key
    }
    if ($missing.Count -eq 0) { return $values }

    $file = Join-Path $script:Repo '.env.local'
    $text = ''
    if (Test-Path -LiteralPath $file) {
        $text = Get-Content -LiteralPath $file -Raw
        if ($text -and -not $text.EndsWith([Environment]::NewLine)) { $text += [Environment]::NewLine }
    } else {
        $text = '# 本地开发 / 测试环境的本机配置。.gitignore 已忽略 .env.*，不会进仓库。' + [Environment]::NewLine
    }
    foreach ($key in $missing) {
        $bytes = [byte[]]::new(32)
        [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
        $value = [Convert]::ToBase64String($bytes)
        $values[$key] = $value
        $text += $key + '=' + $value + [Environment]::NewLine
    }
    Set-Content -LiteralPath $file -Value $text -NoNewline -Encoding utf8
    $script:LocalEnv = $null
    Say ('  .env.local 补写了 ' + ($missing -join ' / ') + '（本地密钥，不入库）') 'DarkGray'
    return $values
}

# ---------- 数据库 ----------
# 凭据的单一出处是 scripts/dev-lib.mjs 的 DEV_USER / DEV_PASS（node scripts/dev.mjs 用的同一份）。
# 这里通过 node 打印出来，而不是在 PowerShell 里再抄一份：抄一份就是第二个出处，
# 改库口令时必有一边忘。
function Get-DevCredentials {
    if ($null -ne $script:DevCred) { return $script:DevCred }
    $node = Require-Tool 'node'
    $code = "import { DEV_USER, DEV_PASS } from './scripts/dev-lib.mjs'; console.log(JSON.stringify([DEV_USER, DEV_PASS]))"
    $result = Run-Capture $node @('--input-type=module', '-e', $code) $script:Repo
    if ($result.Code -ne 0) {
        throw ('读不到 scripts/dev-lib.mjs 里的开发库凭据：' + ($result.Out + $result.Err).Trim())
    }
    $pair = @($result.Out.Trim() | ConvertFrom-Json)
    $script:DevCred = @{ User = [string]$pair[0]; Pass = [string]$pair[1] }
    return $script:DevCred
}

function New-DbUrl([string]$User, [string]$Pass, [int]$Port, [string]$Database) {
    # 拆成几段拼，不写成一整条 URL 字面量：整条字面量容易被文本层当成凭据抹掉，
    # 也看不出哪一段是口令。
    return 'postgres://' + $User + ':' + $Pass + '@127.0.0.1:' + $Port + '/' + $Database + '?sslmode=disable'
}

function Invoke-Psql {
    param([string]$Url, [string[]]$SqlArgs = @())
    $psql = Get-PsqlPath
    $tag = [guid]::NewGuid().ToString('N').Substring(0, 8)
    $outFile = Join-Path $script:RunDir "psql-$tag.out"
    $errFile = Join-Path $script:RunDir "psql-$tag.err"
    Remove-Item -LiteralPath $outFile, $errFile -Force -ErrorAction SilentlyContinue
    $argLine = Join-ArgLine (@($Url) + $SqlArgs)
    $proc = Start-Process -FilePath $psql -ArgumentList $argLine -NoNewWindow -PassThru -Wait -RedirectStandardOutput $outFile -RedirectStandardError $errFile
    $out = if (Test-Path -LiteralPath $outFile) { Get-Content -LiteralPath $outFile -Raw } else { '' }
    $err = if (Test-Path -LiteralPath $errFile) { Get-Content -LiteralPath $errFile -Raw } else { '' }
    Remove-Item -LiteralPath $outFile, $errFile -Force -ErrorAction SilentlyContinue
    return @{ Code = $proc.ExitCode; Out = ($out + ''); Err = ($err + '') }
}

function Get-BaseDbUrl {
    # 显式配置优先：写下来的就是用户要的，连不上就报错，不偷偷换口——
    # 否则「我明明指了 5433，它却连到 5432」这种事没人查得出来。
    if ($script:BaseDbUrl) { return $script:BaseDbUrl }
    $explicit = Get-Setting 'DATABASE_URL'
    if ($explicit) {
        $script:BaseDbUrl = $explicit
        return $explicit
    }

    $cred = Get-DevCredentials
    $tried = @()
    foreach ($port in @(5432, 5433)) {
        $url = New-DbUrl $cred.User $cred.Pass $port 'postgres'
        $probe = Invoke-Psql -Url $url -SqlArgs @('-tA', '-w', '-c', 'select 1')
        if ($probe.Code -eq 0) {
            Say ('  库：127.0.0.1:' + $port + '（凭据取自 scripts/dev-lib.mjs）') 'DarkGray'
            $script:BaseDbUrl = $url
            return $url
        }
        $detail = (($probe.Err + $probe.Out) -replace '\s+', ' ').Trim()
        $tried += ('  127.0.0.1:' + $port + ' → ' + $detail)
    }
    throw ('找不到能连的库：127.0.0.1 的 5432 与 5433 都连不上。' + [Environment]::NewLine +
        ($tried -join [Environment]::NewLine) + [Environment]::NewLine +
        '处置：在 .env.local 里写一行 DATABASE_URL=…（格式见 docs/开发环境.md）后重跑。')
}

function Get-DbUrlFor([string]$Database) {
    # 只换路径那一段（库名），凭据 / 主机 / 端口 / 查询串都保留。
    $base = Get-BaseDbUrl
    $rx = [regex]'/(?<db>[^/?]+)(?<tail>\?|$)'
    if (-not $rx.IsMatch($base)) {
        throw ('认不出连接串里的库名：' + ($base -replace '//[^/]*@', '//***@'))
    }
    $replace = [System.Text.RegularExpressions.MatchEvaluator] { param($m) '/' + $Database + $m.Groups['tail'].Value }
    return $rx.Replace($base, $replace, 1)
}

function Get-KitDbUrl {
    if ($script:KitDbUrl) { return $script:KitDbUrl }
    $script:KitDbUrl = Get-DbUrlFor $script:DbName
    return $script:KitDbUrl
}

function Get-AdminDbUrl { return (Get-DbUrlFor 'postgres') }

function Psql-Scalar([string]$Sql, [string]$Url = '') {
    if (-not $Url) { $Url = Get-KitDbUrl }
    $file = Join-Path $script:RunDir 'query.sql'
    Set-Content -LiteralPath $file -Value $Sql -Encoding utf8
    $result = Invoke-Psql -Url $Url -SqlArgs @('-tA', '-w', '-v', 'ON_ERROR_STOP=1', '-f', $file)
    if ($result.Code -ne 0) { throw ('psql 失败：' + $result.Err.Trim()) }
    return $result.Out.Trim()
}

# 账号与口令只写在 accounts.psd1 一处：env.ps1 用它建号，verify.ps1 用它登录。
function Get-Accounts {
    $file = Join-Path $script:Kit 'demo-accounts.psd1'
    if (-not (Test-Path -LiteralPath $file)) { throw "找不到 $file" }
    return Import-PowerShellDataFile -LiteralPath $file
}

#requires -Version 7
<#
  demo-kit / verify.ps1 —— 手动验收用的接口级检查。

  用法（在仓库根目录）：
      pwsh -File scripts/demo-kit/verify.ps1           跑一遍，打印 PASS / FAIL / SKIP 表
      pwsh -File scripts/demo-kit/verify.ps1 -Clean    跑完顺手删掉这一轮建的验收草稿

  它做三件事：
    1. 用 demo-author / demo-admin 两个账号登录，拿到会话 cookie；
    2. 逐条打接口，把「这一批改动」的可验证行为跑一遍；
    3. 打印 PASS / FAIL / SKIP 表，任一 FAIL 时退出码为 1。

  前置：先用 env.ps1 up 起好三个服务（后端 / 目录夹具 / 前端）与库。
  脚本会真的往库里写东西（草稿作品、目录同步记账），这是验收的一部分，不是副作用。
#>
param(
    [switch]$Clean
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$Base      = $ApiBase
$Catalog   = $CatalogUrl
$Web       = $WebBase
$Package   = Join-Path $Kit 'sample.html'
$Work      = Join-Path $env:TEMP ('demo-kit-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$Accounts  = Get-Accounts
$AuthorPwd = $Accounts.Author.Password
$AdminPwd  = $Accounts.Admin.Password
$DbUrl     = Get-KitDbUrl

New-Item -ItemType Directory -Path $Work -Force | Out-Null
$AuthorJar = Join-Path $Work 'author.jar'
$AdminJar  = Join-Path $Work 'admin.jar'

$Results = [System.Collections.Generic.List[object]]::new()

function Api {
    param(
        [Parameter(Mandatory)][string]$Method,
        [Parameter(Mandatory)][string]$Path,
        [string]$Jar,
        [string]$Json,
        [string[]]$Form
    )
    $body = Join-Path $Work ('body-' + [guid]::NewGuid().ToString('N') + '.txt')
    $curlArgs = @('-sS', '-o', $body, '-w', '%{http_code}', '-X', $Method)
    if ($Jar) { $curlArgs += @('-b', $Jar, '-c', $Jar) }
    if ($Json) { $curlArgs += @('-H', 'content-type: application/json', '--data-binary', $Json) }
    if ($Form) { foreach ($f in $Form) { $curlArgs += @('-F', $f) } }
    $curlArgs += ($Base + $Path)
    $code = & curl.exe @curlArgs
    $text = ''
    if (Test-Path -LiteralPath $body) { $text = Get-Content -LiteralPath $body -Raw }
    $parsed = $null
    if ($text) { try { $parsed = $text | ConvertFrom-Json } catch { $parsed = $null } }
    [pscustomobject]@{ Status = [int]$code; Text = $text; Json = $parsed }
}

function Assert-True {
    param($Cond, [string]$Msg)
    if (-not $Cond) { throw $Msg }
}

function Check {
    param([string]$Id, [string]$Name, [scriptblock]$Body)
    try {
        $detail = & $Body
        $Results.Add([pscustomobject]@{ Id = $Id; Name = $Name; State = 'PASS'; Detail = [string]$detail })
        Write-Host ('  PASS  ' + $Id + '  ' + $Name) -ForegroundColor Green
    } catch {
        $Results.Add([pscustomobject]@{ Id = $Id; Name = $Name; State = 'FAIL'; Detail = $_.Exception.Message })
        Write-Host ('  FAIL  ' + $Id + '  ' + $Name) -ForegroundColor Red
        Write-Host ('        ' + $_.Exception.Message) -ForegroundColor DarkRed
    }
}

function Skip {
    param([string]$Id, [string]$Name, [string]$Why)
    $Results.Add([pscustomobject]@{ Id = $Id; Name = $Name; State = 'SKIP'; Detail = $Why })
    Write-Host ('  SKIP  ' + $Id + '  ' + $Why) -ForegroundColor Yellow
}

function Submit-Demo {
    param([string]$Title, [string[]]$Slugs = @(), [string[]]$Calls = @(), [string]$Jar = $AuthorJar)
    $form = @(('title=' + $Title), 'demoType=web', ('package=@' + $Package + ';type=text/html'))
    foreach ($s in $Slugs) { $form += ('modelSlugs=' + $s) }
    foreach ($c in $Calls) { $form += ('modelCalls=' + $c) }
    Api -Method POST -Path '/api/v1/demos' -Jar $Jar -Form $form
}

# psql 不走管道（理由见 common.ps1 的 Invoke-Psql）。
# -v ON_ERROR_STOP=1 是必须的：没有它，v10 的 SQL 报错也返回 rc 0，
# 「插入被挡住」会被误判成 PASS——这条是 2026-11-18 真踩到的。
function Query-Scalar {
    param([string]$Sql)
    $file = Join-Path $Work ('q-' + [guid]::NewGuid().ToString('N').Substring(0, 6) + '.sql')
    Set-Content -LiteralPath $file -Value $Sql -Encoding utf8
    $r = Invoke-Psql -Url $DbUrl -SqlArgs @('-tA', '-w', '-v', 'ON_ERROR_STOP=1', '-f', $file)
    if ($r.Code -ne 0) { throw ('psql 失败：' + $r.Err.Trim()) }
    return $r.Out.Trim()
}

# 这套检查依赖验收夹具（demo-* 作品）。当前检出没有 #419–#469 的迁移时，env.ps1 会跳过夹具，
# 此时直接说清楚要换源码，而不是让 11 条检查逐条 FAIL 成「好像功能全坏了」。
$fixtureCount = -1
try { $fixtureCount = [int](Query-Scalar "select count(*) from demos where slug like 'demo-%'") } catch { $fixtureCount = -1 }
if ($fixtureCount -ne 3) {
    Write-Host ('库里没有验收夹具（demo-* 作品 ' + $fixtureCount + ' 件）。') -ForegroundColor Yellow
    Write-Host '  这套检查要在验收环境上跑：pwsh -File scripts/demo-kit/env.ps1 up -Ref origin/dev' -ForegroundColor Yellow
    Write-Host '  当前检出的库没有这批迁移，env.ps1 会跳过夹具（站点本身仍可用）。' -ForegroundColor Yellow
    exit 1
}

Write-Host ''
Write-Host 'demo-kit 验收（接口级）' -ForegroundColor Cyan
Write-Host ('后端 ' + $Base + ' · 库 ' + $DbName + ' · 包 ' + $Package) -ForegroundColor DarkGray
Write-Host ''

# ---------- v0 三个服务都在 ----------
Check -Id 'v0' -Name '三个服务都在（后端 / 目录夹具 / 前端）' -Body {
    $h = Api -Method GET -Path '/healthz'
    Assert-True ($h.Status -eq 200) ('后端 /healthz 返回 ' + $h.Status)
    $c = & curl.exe -sS -o NUL -w '%{http_code}' $Catalog
    Assert-True ([int]$c -eq 200) ('目录夹具 ' + $Catalog + ' 返回 ' + $c)
    $w = & curl.exe -sS -o NUL -w '%{http_code}' ($Web + '/')
    Assert-True ([int]$w -eq 200) ('前端 ' + $Web + ' 返回 ' + $w)
    '后端 200 · 目录夹具 200 · 前端 200'
}

# ---------- 登录 ----------
$login = Api -Method POST -Path '/api/v1/auth/login' -Jar $AuthorJar -Json (@{ identifier = 'author@demo.local'; password = $AuthorPwd } | ConvertTo-Json -Compress)
if ($login.Status -ne 200) { throw ('作者登录失败：' + $login.Status + ' ' + $login.Text) }
$adminLogin = Api -Method POST -Path '/api/v1/auth/login' -Jar $AdminJar -Json (@{ identifier = 'admin@demo.local'; password = $AdminPwd } | ConvertTo-Json -Compress)
if ($adminLogin.Status -ne 200) { throw ('管理员登录失败：' + $adminLogin.Status + ' ' + $adminLogin.Text) }
Write-Host '  两个账号都登录成功（demo-author / demo-admin）' -ForegroundColor DarkGray
Write-Host ''

# ---------- v1 #468 目录外的模型名 ----------
Check -Id 'v1' -Name '#468 目录外的模型名一律 400，并点名' -Body {
    $r = Submit-Demo -Title '验收：目录外的模型名' -Slugs @('no-such-model-xyz')
    Assert-True ($r.Status -eq 400) ('状态码 ' + $r.Status + '，想要 400：' + $r.Text)
    Assert-True ($r.Text -like '*no-such-model-xyz*') ('400 正文没点名没认出来的名字：' + $r.Text)
    '400，正文点名 no-such-model-xyz'
}

# ---------- v2 #445 4d 版本往返（读路径） ----------
Check -Id 'v2' -Name '#445 4d 作品详情带出「用的是哪一版」' -Body {
    $d = Api -Method GET -Path '/api/v1/demos/demo-fee2d167'
    Assert-True ($d.Status -eq 200) ('详情返回 ' + $d.Status + '：' + $d.Text)
    $m = $d.Json.models[0]
    Assert-True ($m.checkpoint.label -eq '1017') ('详情里的版本是 "' + $m.checkpoint.label + '"，想要 1017')
    Assert-True ($m.slug -eq 'deepseek-v4-flash') ('解析成了 ' + $m.slug)
    'demo-fee2d167 → checkpoint.label = 1017（releasedOn 为空，因为没登记发布日期）'
}

# ---------- v3 #445 4d 凭据拒收 ----------
Check -Id 'v3' -Name '#445 4d 带凭据的端点地址 400，且不回显凭据' -Body {
    # 口令用变量拼进去：同一条串里既有 URL 里的凭据、又有「正文不许出现它」的断言，
    # 两边必须是同一个值，否则口令换了之后断言会在「没回显」上照样通过。
    $secret = 'hunter2'
    $bad = @(
        ('{"ref":"deepseek-v4-flash","endpoint":"https://someone:' + $secret + '@api.example.com/v1"}'),
        ('{"ref":"deepseek-v4-flash","endpoint":"https://api.example.com/v1?api_key=' + $secret + '"}')
    )
    foreach ($c in $bad) {
        $r = Submit-Demo -Title '验收：带凭据的端点' -Slugs @('deepseek-v4-flash') -Calls @($c)
        Assert-True ($r.Status -eq 400) ('带凭据的地址返回 ' + $r.Status + '，想要 400：' + $r.Text)
        Assert-True ($r.Text -notlike ('*' + $secret + '*')) ('400 正文回显了凭据：' + $r.Text)
    }
    '两种凭据形状都 400，正文不含口令原文'
}

# ---------- v4 #445 4d 重复上报只留一行 ----------
Check -Id 'v4' -Name '#445 4d 同一端点重复上报只留一行 offerings' -Body {
    $call = '{"ref":"deepseek-v4-flash","endpoint":"https://api.deepseek.com/v1","checkpoint":"1017"}'
    $a = Submit-Demo -Title '验收：重复上报 A' -Slugs @('deepseek-v4-flash') -Calls @($call)
    $b = Submit-Demo -Title '验收：重复上报 B' -Slugs @('deepseek-v4-flash') -Calls @($call)
    Assert-True ($a.Status -eq 201 -and $b.Status -eq 201) ('两次投稿应当都 201，实际 ' + $a.Status + ' / ' + $b.Status)
    $n = Query-Scalar "select count(*) from model_offerings where authority = 'endpoint' and provider_id = 'https://api.deepseek.com/v1'"
    Assert-True ($n -eq '1') ('同一端点落了 ' + $n + ' 行，想要 1 行')
    $ck = Query-Scalar "select checkpoint_id from model_offerings where authority = 'endpoint' and provider_id = 'https://api.deepseek.com/v1'"
    Assert-True ($ck -eq '3') ('offerings 上记的 checkpoint_id 是 ' + $ck + '，想要 3（1017 那一版）')
    '连报两次，model_offerings 仍是 1 行，checkpoint_id = 3'
}

# ---------- v5 #465 待审条数没有上限 ----------
Check -Id 'v5' -Name '#465 连投 6 条都成功（待审没有条数上限）' -Body {
    $codes = @()
    for ($i = 1; $i -le 6; $i++) {
        $r = Submit-Demo -Title ('验收：连投 ' + $i)
        $codes += $r.Status
    }
    $bad = $codes | Where-Object { $_ -ne 201 }
    Assert-True ($null -eq $bad) ('有投稿没成功：' + ($codes -join ','))
    '6 条全部 201（撤掉上限前，第 6 条会是 429）'
}

# ---------- v6 #420 并发同名投稿 ----------
Check -Id 'v6' -Name '#420 并发同名投稿都成功，slug 不撞' -Body {
    # 标题里不能有空格：Start-Process 会把参数列表拼成命令行，空格会把 -F 的值切成两段，
    # 多出来的那段会被 curl 当成第二个 URL（实测会去连一个不存在的主机）。
    $title = '验收并发同名' + [guid]::NewGuid().ToString('N').Substring(0, 6)
    $mk = {
        param($tag, $t, $pkg, $jar, $base, $dir)
        $bodyFile = Join-Path $dir ($tag + '.body')
        $codeFile = Join-Path $dir ($tag + '.code')
        $a = @('-sS', '-o', $bodyFile, '-w', '%{http_code}', '-b', $jar, '-F', ('title=' + $t), '-F', 'demoType=web', '-F', ('package=@' + $pkg + ';type=text/html'), ($base + '/api/v1/demos'))
        $p = Start-Process -FilePath 'curl.exe' -ArgumentList $a -PassThru -NoNewWindow -RedirectStandardOutput $codeFile
        $p.WaitForExit()
    }
    & $mk 'c1' $title $Package $AuthorJar $Base $Work
    & $mk 'c2' $title $Package $AuthorJar $Base $Work
    $c1 = (Get-Content -LiteralPath (Join-Path $Work 'c1.code') -Raw).Trim()
    $c2 = (Get-Content -LiteralPath (Join-Path $Work 'c2.code') -Raw).Trim()
    Assert-True ($c1 -eq '201' -and $c2 -eq '201') ('两个并发投稿的状态码是 ' + $c1 + ' / ' + $c2)
    $j1 = (Get-Content -LiteralPath (Join-Path $Work 'c1.body') -Raw) | ConvertFrom-Json
    $j2 = (Get-Content -LiteralPath (Join-Path $Work 'c2.body') -Raw) | ConvertFrom-Json
    Assert-True ($j1.slug -ne $j2.slug) ('两个投稿拿到了同一个 slug：' + $j1.slug)
    ('两个并发同名投稿都 201：' + $j1.slug + ' / ' + $j2.slug)
}

# ---------- v7 #419 别名解析取最小 id ----------
Check -Id 'v7' -Name '#419 别名同时挂两个模型时按 id 最小解析' -Body {
    $d = Api -Method GET -Path '/api/v1/demos/demo-8036f23b'
    $m = $d.Json.models[0]
    Assert-True ($m.slug -eq 'demo-alias-low') ('解析成了 ' + $m.slug + '，想要 demo-alias-low')
    Assert-True ($m.aliases -contains 'demo-shared-alias') ('别名没带出来：' + ($m.aliases -join ','))
    'demo-shared-alias → demo-alias-low（id 10 < 11），aliases 带出原名'
}

# ---------- v8 #446 / #447 合并链跟到终点 ----------
Check -Id 'v8' -Name '#446 #447 合并链的归宿一路跟到 C（不是只跳一跳）' -Body {
    # 声明本身不替换：详情页仍然是作者写下的那个模型 A，另给一个 mergedIntoSlug 说「它现在归 C」。
    # 换掉整行会让「作者当初声明的是谁」消失，与「不改写作者自述」的规矩相反。
    $d = Api -Method GET -Path '/api/v1/demos/demo-699fe783'
    $m = $d.Json.models[0]
    Assert-True ($m.slug -eq 'demo-merge-a') ('详情里的模型是 ' + $m.slug + '，想要 demo-merge-a（作者声明的那个）')
    Assert-True ($m.mergedIntoSlug -eq 'demo-merge-c') ('归宿是 ' + $m.mergedIntoSlug + '，想要 demo-merge-c——A→B→C 要走到底，不能停在 B')

    $b = Api -Method GET -Path '/api/v1/models/demo-merge-b'
    Assert-True ($b.Json.model.mergedIntoSlug -eq 'demo-merge-c') ('B 的归宿是 ' + $b.Json.model.mergedIntoSlug + '，想要 demo-merge-c')

    $c = Api -Method GET -Path '/api/v1/models/demo-merge-c'
    Assert-True ($c.Json.model.mergedIntoSlug -eq '') ('终点 C 的归宿应当是空，实际是 ' + $c.Json.model.mergedIntoSlug)
    '详情：demo-merge-a 的归宿 demo-merge-c；B 的归宿也是 demo-merge-c；C 自己为空'
}

# ---------- v9 #421 目录同步按条更新 ----------
Check -Id 'v9' -Name '#421 目录同步按条更新（第二次 skipped=true）' -Body {
    $first = Api -Method POST -Path '/api/v1/admin/models/sync' -Jar $AdminJar -Json '{}'
    Assert-True ($first.Status -eq 200) ('第一次同步返回 ' + $first.Status + '：' + $first.Text)
    $second = Api -Method POST -Path '/api/v1/admin/models/sync' -Jar $AdminJar -Json '{}'
    Assert-True ($second.Status -eq 200) ('第二次同步返回 ' + $second.Status + '：' + $second.Text)
    Assert-True ($second.Json.skipped -eq $true) ('第二次同步 skipped = ' + $second.Json.skipped + '，想要 true')
    ('第一次 items=' + $first.Json.items + ' skipped=' + $first.Json.skipped + '；第二次 skipped=true（payload 没变就不重写）')
}

# ---------- v10 #449 版本表的约束（数据库层） ----------
Check -Id 'v10' -Name '#449 版本表约束：错配的 (checkpoint, model) 插不进去' -Body {
    # 不写死 id：库重建后主键会变，写死就只能证明「我猜对了上一次的数字」。
    # 选的这一对必须**本来没挂在一起**，否则先撞的会是 demo_revision_models 的主键，
    # 那样验的是「重复声明会撞主键」，不是版本表那条复合外键。
    # 这里拿 demo-merge-a（没在 demo-699fe783 上声明过）+ deepseek-v4-flash 的 1017 版：
    # 那个版本属于别的模型，复合外键必须拒绝。
    $sql = "begin; insert into demo_revision_models (revision_id, model_id, checkpoint_id) " +
           "select (select current_revision_id from demos where slug = 'demo-699fe783'), " +
           "(select id from models where slug = 'demo-alias-high'), " +
           "(select c.id from model_checkpoints c join models m on m.id = c.model_id where m.slug = 'deepseek-v4-flash' and c.label = '1017'); " +
           "rollback;"
    $out = ''
    try { $out = Query-Scalar $sql } catch { $out = $_.Exception.Message }
    $hit = ($out -like '*fk_demo_revision_models_checkpoint_id*') -or ($out -like '*is not present in table*')
    Assert-True $hit ('插入没有被外键挡住，返回：' + $out)
    '复合外键挡住了：不属于这个模型的版本 id 挂不上去'
}

# ---------- 汇总 ----------
Write-Host ''
$pass = ($Results | Where-Object { $_.State -eq 'PASS' }).Count
$fail = ($Results | Where-Object { $_.State -eq 'FAIL' }).Count
$skip = ($Results | Where-Object { $_.State -eq 'SKIP' }).Count
Write-Host ('合计：PASS ' + $pass + ' · FAIL ' + $fail + ' · SKIP ' + $skip) -ForegroundColor Cyan
Write-Host ''
$Results | Format-Table -AutoSize -Property Id, State, Name, Detail | Out-String -Width 200 | Write-Host

# ---------- 收尾：这一轮建了多少条草稿 ----------
# 中文不能走 psql -c（命令行编码会把多字节字符打坏），一律落成 .sql 文件再 -f。
$created = -1
try { $created = [int](Query-Scalar "SELECT count(*) FROM demos WHERE title LIKE '验收%';") } catch { $created = -1 }
if ($Clean) {
    $delFile = Join-Path $Work 'cleanup.sql'
    Set-Content -LiteralPath $delFile -Encoding utf8 -Value "DELETE FROM demos WHERE title LIKE '验收%';"
    $r = Invoke-Psql -Url $DbUrl -SqlArgs @('-w', '-v', 'ON_ERROR_STOP=1', '-f', $delFile)
    Write-Host ('已清掉验收草稿：' + $r.Out.Trim()) -ForegroundColor DarkGray
} elseif ($created -gt 0) {
    Write-Host ('库里现在有 ' + $created + ' 条标题以「验收」开头的草稿（都是草稿，不会出现在公开列表）。') -ForegroundColor DarkGray
    Write-Host '想清掉它们：pwsh -File scripts/demo-kit/verify.ps1 -Clean' -ForegroundColor DarkGray
}
Write-Host ''

if ($fail -gt 0) { exit 1 }
exit 0

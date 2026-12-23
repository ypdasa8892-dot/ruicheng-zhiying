<#
.SYNOPSIS
    睿成智盈 · 生图工作台 —— 本地一键启动

.DESCRIPTION
    检查环境 → 启动服务 → 等待就绪 → 显示访问地址 → 打开浏览器。
    不用 Docker，直接在本机跑起来。

.PARAMETER Port
    监听端口，默认 5770

.PARAMETER NoOpen
    启动后不自动打开浏览器

.PARAMETER Stop
    停止正在运行的服务

.PARAMETER Status
    查看当前运行状态

.EXAMPLE
    .\scripts\launch.ps1
    .\scripts\launch.ps1 -Stop
#>
[CmdletBinding()]
param(
    # 端口优先级：命令行 -Port > .env 的 PORT > 默认 5770
    [int]$Port = 0,
    [switch]$NoOpen,
    [switch]$Stop,
    [switch]$Status
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.Encoding]::UTF8
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

# 项目根目录（本脚本在 scripts/ 下）
$AppDir = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $AppDir 'server\index.js'))) {
    # 兼容被直接放在根目录执行的情况
    $AppDir = $PSScriptRoot
}
$LogDir = Join-Path $AppDir 'tmp'
$OutLog = Join-Path $LogDir 'server.out.log'
$ErrLog = Join-Path $LogDir 'server.err.log'
$PidFile = Join-Path $LogDir 'server.pid'

# 端口优先级：命令行 -Port > .env 的 PORT > 默认 5770
# 之前固定默认 5770 会覆盖 .env，导致改了 .env 的端口却不生效。
if ($Port -le 0) {
    $envPort = 0
    $envFileForPort = Join-Path $AppDir '.env'
    if (Test-Path $envFileForPort) {
        $m = Select-String -Path $envFileForPort -Pattern '^\s*PORT\s*=\s*(\d+)' -ErrorAction SilentlyContinue |
             Select-Object -First 1
        if ($m -and $m.Matches.Count -gt 0) {
            $envPort = [int]$m.Matches[0].Groups[1].Value
        }
    }
    $Port = if ($envPort -gt 0) { $envPort } else { 5770 }
}

function Write-Title($text) {
    Write-Host ''
    Write-Host '  ============================================' -ForegroundColor DarkCyan
    Write-Host "   $text" -ForegroundColor Cyan
    Write-Host '  ============================================' -ForegroundColor DarkCyan
}
function Write-Ok($text) { Write-Host "  [OK] $text" -ForegroundColor Green }
function Write-Warn2($text) { Write-Host "  [!]  $text" -ForegroundColor Yellow }
function Write-Err($text) { Write-Host "  [X]  $text" -ForegroundColor Red }
function Write-Info($text) { Write-Host "  [..] $text" -ForegroundColor Gray }

function Get-Url { "http://127.0.0.1:$Port" }

function Test-Health {
    param([int]$TimeoutMs = 1500)
    try {
        $r = Invoke-RestMethod -Uri "$(Get-Url)/api/health" -TimeoutSec ([math]::Max(1, [int]($TimeoutMs / 1000))) -ErrorAction Stop
        return [bool]$r.ok
    } catch {
        return $false
    }
}

# 找到指定端口上的监听进程
function Get-PortOwner {
    param([int]$P)
    try {
        $conn = Get-NetTCPConnection -LocalPort $P -State Listen -ErrorAction Stop |
                Select-Object -First 1
        if ($conn) { return [int]$conn.OwningProcess }
    } catch {}
    # 回退：用 netstat 解析
    try {
        $line = netstat -ano | Select-String ":$P\s" | Select-String 'LISTENING' | Select-Object -First 1
        if ($line) {
            $parts = ($line.ToString() -split '\s+') | Where-Object { $_ }
            $last = $parts[-1]
            if ($last -match '^\d+$') { return [int]$last }
        }
    } catch {}
    return $null
}

# 取局域网 IP（优先默认路由那张网卡，排除虚拟网卡）
function Get-LanIPs {
    $exclude = 'VMware|VirtualBox|Hyper-V|docker|vEthernet|Loopback|WSL|vgate|TAP|VPN'
    $ips = @()
    try {
        $default = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
                   Sort-Object RouteMetric | Select-Object -First 1
        if ($default) {
            $ip = Get-NetIPAddress -InterfaceIndex $default.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                  Select-Object -First 1
            if ($ip) { $ips += $ip.IPAddress }
        }
    } catch {}
    try {
        $all = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
               Where-Object {
                   $_.IPAddress -notlike '127.*' -and
                   $_.IPAddress -notlike '169.254.*' -and
                   $_.IPAddress -notlike '172.1[6-9].*' -and
                   $_.IPAddress -notlike '172.2[0-9].*' -and
                   $_.IPAddress -notlike '172.3[0-1].*' -and
                   $_.InterfaceAlias -notmatch $exclude
               }
        foreach ($a in $all) { if ($ips -notcontains $a.IPAddress) { $ips += $a.IPAddress } }
    } catch {}
    return $ips
}

# ============================================================
#  状态查看
# ============================================================
if ($Status) {
    Write-Title '运行状态'
    $owner = Get-PortOwner -P $Port
    if ($owner) {
        $proc = Get-Process -Id $owner -ErrorAction SilentlyContinue
        $alive = Test-Health
        Write-Host "  端口 $Port    被 PID $owner 占用" -ForegroundColor White
        if ($proc) {
            Write-Host "  进程         $($proc.ProcessName)" -ForegroundColor White
            Write-Host "  启动时间     $($proc.StartTime.ToString('yyyy-MM-dd HH:mm:ss'))" -ForegroundColor White
            Write-Host "  内存占用     $([math]::Round($proc.WorkingSet64 / 1MB)) MB" -ForegroundColor White
        }
        if ($alive) { Write-Ok '服务健康检查通过' } else { Write-Warn2 '端口在监听，但健康检查失败' }
        Write-Host ''
        Write-Host "  访问地址     $(Get-Url)" -ForegroundColor Cyan
    } else {
        Write-Warn2 "端口 $Port 没有服务在运行"
        Write-Host "  启动：  .\启动.bat" -ForegroundColor Gray
    }
    Write-Host ''
    exit 0
}

# ============================================================
#  停止
# ============================================================
if ($Stop) {
    Write-Title '停止服务'
    $stopped = $false

    if (Test-Path $PidFile) {
        $oldPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($oldPid -match '^\d+$') {
            $p = Get-Process -Id ([int]$oldPid) -ErrorAction SilentlyContinue
            if ($p) {
                Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue
                Write-Info "已结束进程 $oldPid（来自 pid 文件）"
                $stopped = $true
            }
        }
        Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    }

    $owner = Get-PortOwner -P $Port
    if ($owner) {
        $p = Get-Process -Id $owner -ErrorAction SilentlyContinue
        if ($p) {
            Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
            Write-Info "已结束占用端口 $Port 的进程 $owner"
            $stopped = $true
        }
    }

    Start-Sleep -Milliseconds 800
    if (Test-Health) {
        Write-Err '服务仍在响应，可能有其他实例'
        exit 1
    }
    if ($stopped) { Write-Ok '服务已停止' } else { Write-Warn2 '没有正在运行的服务' }
    Write-Host ''
    exit 0
}

# ============================================================
#  启动
# ============================================================
Write-Title '睿成智盈 · 生图工作台'

# ---------- 1. 检查 Node ----------
Write-Info '检查 Node.js…'
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Err '未找到 Node.js'
    Write-Host ''
    Write-Host '  请先安装 Node.js 22.5 或更高版本：' -ForegroundColor White
    Write-Host '    https://nodejs.org/' -ForegroundColor Cyan
    Write-Host ''
    Read-Host '按回车退出'
    exit 1
}

$nodeVer = (& node -v) -replace '^v', ''
Write-Host "       当前版本 v$nodeVer" -ForegroundColor White

$parts = $nodeVer -split '\.'
$major = [int]$parts[0]
$minor = [int]$parts[1]
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 5)) {
    Write-Err "Node.js 版本过低，需要 22.5 或更高（当前 v$nodeVer）"
    Write-Host ''
    Write-Host '  本项目使用 Node 内置的 node:sqlite，低版本无法运行。' -ForegroundColor White
    Write-Host '  请升级： https://nodejs.org/' -ForegroundColor Cyan
    Write-Host ''
    Read-Host '按回车退出'
    exit 1
}
Write-Ok "Node.js v$nodeVer"

# ---------- 2. 检查 .env ----------
Write-Info '检查配置文件…'
$envFile = Join-Path $AppDir '.env'
$envExample = Join-Path $AppDir '.env.example'
if (-not (Test-Path $envFile)) {
    if (Test-Path $envExample) {
        Copy-Item $envExample $envFile -Force
        Write-Warn2 '未找到 .env，已从 .env.example 复制'
        Write-Host '       请填入 API Key 与管理员密码后重新启动' -ForegroundColor Yellow
    } else {
        Write-Warn2 '未找到 .env，将以默认配置启动（无 Key，仅 Mock 通道可用）'
    }
} else {
    # 简单校验是否填了至少一个真实 Key
    $envText = Get-Content $envFile -Raw -ErrorAction SilentlyContinue
    $hasKey = ($envText -match 'ARK_API_KEY=\S+' -and $envText -notmatch 'ARK_API_KEY=\s*$') -or
              ($envText -match 'NEWWORLD_API_KEY=\S+')
    if ($hasKey) { Write-Ok '配置文件 .env 已就绪（含 API Key）' }
    else { Write-Warn2 '配置文件 .env 存在，但似乎没有填 API Key（只能跑 Mock 通道）' }
}

# ---------- 3. 数据目录 ----------
Write-Info '准备数据目录…'
foreach ($d in @('data', 'data\uploads', 'data\uploads\originals', 'data\uploads\results',
                 'data\uploads\sku', 'data\uploads\refs', 'data\exports', 'tmp')) {
    $p = Join-Path $AppDir $d
    if (-not (Test-Path $p)) { New-Item -ItemType Directory -Path $p -Force | Out-Null }
}
Write-Ok '数据目录就绪'

# ---------- 4. 处理端口占用 ----------
Write-Info "检查端口 $Port…"
$owner = Get-PortOwner -P $Port
if ($owner) {
    if (Test-Health) {
        Write-Warn2 "服务已在运行（PID $owner），直接打开浏览器"
        if (-not $NoOpen) { Start-Process "$(Get-Url)" }
        Write-Host ''
        Write-Host "  访问地址： $(Get-Url)" -ForegroundColor Cyan
        Write-Host ''
        exit 0
    }
    Write-Warn2 "端口 $Port 被 PID $owner 占用，正在停止旧进程…"
    Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 900
    if (Get-PortOwner -P $Port) {
        Write-Err "端口 $Port 仍被占用，请手动结束该进程后重试"
        Write-Host "       taskkill /f /pid $owner" -ForegroundColor Gray
        Read-Host '按回车退出'
        exit 1
    }
}
Write-Ok "端口 $Port 可用"

# ---------- 5. 启动服务 ----------
Write-Info '启动服务…'
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
# 每次启动清空旧日志，便于排查
Remove-Item $OutLog, $ErrLog -Force -ErrorAction SilentlyContinue

$serverScript = Join-Path $AppDir 'server\index.js'

<#
  启动方式说明（这里踩过两个坑，别改回去）：

  坑 1：Start-Process -RedirectStandardOutput
        PowerShell 会持有管道句柄并等待子进程结束。服务是常驻进程，
        于是调用方永远卡住（表现为"启动脚本没反应"）。

  坑 2：WMI Win32_Process.Create + cmd 重定向
        当前目录不生效，且中文路径在 cmd 里重定向会失败，日志拿不到。

  最终做法：
    - 用 Start-Process 启动 node，不做任何重定向（立即返回，不阻塞）
    - 日志改由 node 进程自己写：通过环境变量 LOG_FILE 告诉它
    - 端口通过环境变量 PORT 传递
#>
$nodeExe = (Get-Command node).Source

# 清空旧日志（若存在）
Remove-Item $OutLog -Force -ErrorAction SilentlyContinue

# 用环境变量传参（Start-Process 不重定向时会继承当前进程环境）
$env:PORT = "$Port"
$env:HOST = '0.0.0.0'
$env:LOG_FILE = $OutLog

$proc = $null
try {
    $proc = Start-Process -FilePath $nodeExe `
                          -ArgumentList @($serverScript) `
                          -WorkingDirectory $AppDir `
                          -WindowStyle Hidden `
                          -PassThru `
                          -ErrorAction Stop
} catch {
    Write-Err "启动失败：$($_.Exception.Message)"
    Read-Host '按回车退出'
    exit 1
}

$serverPid = $proc.Id
$serverPid | Set-Content -Path $PidFile -Encoding ASCII
Write-Verbose "node PID：$serverPid"

# ---------- 6. 等待就绪 ----------
$ready = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    if ($proc.HasExited) { break }
    if (Test-Health) { $ready = $true; break }
}

if (-not $ready) {
    Write-Err '服务启动失败'
    Write-Host ''
    if ($proc.HasExited) {
        Write-Host "  进程已退出（退出码 $($proc.ExitCode)）" -ForegroundColor Red
        Write-Host '  尝试以前台方式查看错误原因：' -ForegroundColor Gray
        Write-Host "    node `"$serverScript`"" -ForegroundColor Cyan
        Write-Host ''
        # 前台跑一次拿错误输出（3 秒超时）
        try {
            $test = Start-Job -ScriptBlock {
                param($dir, $port, $s)
                $env:PORT = $port
                Set-Location $dir
                & node $s 2>&1
            } -ArgumentList $AppDir, "$Port", $serverScript
            $null = Wait-Job $test -Timeout 6
            $jobOut = Receive-Job $test -ErrorAction SilentlyContinue
            Stop-Job $test -ErrorAction SilentlyContinue
            Remove-Job $test -Force -ErrorAction SilentlyContinue
            if ($jobOut) {
                Write-Host '  ---- 错误输出 ----' -ForegroundColor DarkGray
                $jobOut | Select-Object -First 20 | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkGray }
            }
        } catch {}
    } else {
        Write-Host '  进程在运行但健康检查未通过，可能还在初始化。' -ForegroundColor Yellow
        Write-Host "  请稍后手动访问 $(Get-Url) 确认。" -ForegroundColor Gray
    }
    Write-Host ''
    Read-Host '按回车退出'
    exit 1
}

Write-Ok "服务已启动（PID $serverPid）"
Write-Host ''

# ---------- 7. 显示地址 ----------
Write-Title '访问地址'
Write-Host ''
Write-Host "    本机      $(Get-Url)" -ForegroundColor Cyan
$lanIps = Get-LanIPs
foreach ($ip in $lanIps) {
    Write-Host "    局域网    http://${ip}:$Port" -ForegroundColor Cyan
}
if (-not $lanIps) {
    Write-Host '    局域网    未检测到内网 IP' -ForegroundColor DarkGray
}

Write-Host ''
Write-Host '    账号      admin' -ForegroundColor White
$passLine = (Get-Content $envFile -ErrorAction SilentlyContinue | Select-String '^ADMIN_PASS=' | Select-Object -First 1)
if ($passLine) {
    $pwd = ($passLine.ToString() -split '=', 2)[1]
    Write-Host "    密码      $pwd" -ForegroundColor White
    if ($pwd -eq 'admin123') {
        Write-Host '              ^ 这是默认弱口令，请尽快修改！' -ForegroundColor Yellow
    }
} else {
    Write-Host '    密码      见 .env 中的 ADMIN_PASS' -ForegroundColor White
}

# ---------- 8. 提示 ----------
Write-Host ''
Write-Title '提示'
Write-Host ''
Write-Host '    - 服务在后台运行，关闭本窗口不会停止' -ForegroundColor Gray
Write-Host '    - 停止服务   双击「停止.bat」' -ForegroundColor Gray
Write-Host '    - 查看日志   tmp\server.out.log' -ForegroundColor Gray
Write-Host '    - 忘记密码   双击「重置密码.bat」' -ForegroundColor Gray
Write-Host ''

# ---------- 9. 打开浏览器 ----------
if (-not $NoOpen) {
    Write-Info '正在打开浏览器…'
    Start-Process (Get-Url)
}
Write-Host ''
Write-Host '  部署完成，可以开始使用了。' -ForegroundColor Green
Write-Host ''

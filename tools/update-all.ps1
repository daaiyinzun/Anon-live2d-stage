[CmdletBinding()]
param(
    [switch]$SkipPull,
    [switch]$SkipDependencies,
    [switch]$SkipAcceptance,
    [switch]$SkipLaunch
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root '源码\anon-live2d-stage'
$logRoot = Join-Path $root '.local-update'
$logPath = Join-Path $logRoot (Get-Date -Format 'yyyyMMdd-HHmmss')
New-Item -ItemType Directory -Path $logPath -Force | Out-Null
Start-Transcript -LiteralPath (Join-Path $logPath 'update.log') -Force | Out-Null

function Invoke-NativeStep {
    param([string]$Name, [scriptblock]$Action)
    Write-Host "`n== $Name ==" -ForegroundColor Cyan
    & $Action
    if ($LASTEXITCODE -ne 0) { throw "$Name 失败，退出码 $LASTEXITCODE。" }
}

try {
    foreach ($required in @('version.json','managed-files.json','README.md','源码\anon-live2d-stage\package.json')) {
        if (-not (Test-Path -LiteralPath (Join-Path $root $required))) { throw "缺少受管文件：$required" }
    }

    $version = Get-Content -LiteralPath (Join-Path $root 'version.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $package = Get-Content -LiteralPath (Join-Path $source 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $runtime = Get-Content -LiteralPath (Join-Path $source 'runtime-version.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ([string]$version.version -ne [string]$package.version) { throw 'version.json 与源码 package.json 版本不一致。' }
    if ([string]$version.releaseId -ne [string]$runtime.releaseId) { throw 'version.json 与 runtime-version.json 的 releaseId 不一致。' }

    $git = Get-Command git.exe -ErrorAction SilentlyContinue
    if (-not $git) { $git = Get-Command git -ErrorAction SilentlyContinue }
    if (-not $SkipPull -and $git -and (Test-Path -LiteralPath (Join-Path $root '.git'))) {
        Push-Location $root
        try {
            $dirty = @(& $git.Source -c "safe.directory=$root" status --porcelain --untracked-files=normal)
            if ($dirty.Count -gt 0) {
                throw "Git 工作树存在未提交改动，已停止联网更新。请先提交、备份或明确处理这些文件。`n$($dirty -join "`n")"
            }
            Invoke-NativeStep '获取远程版本' { & $git.Source -c "safe.directory=$root" fetch origin }
            Invoke-NativeStep '安全快进到最新版本' { & $git.Source -c "safe.directory=$root" pull --ff-only }
        }
        finally { Pop-Location }
    }
    elseif (-not $SkipPull) {
        Write-Warning '当前目录尚未初始化 Git 或找不到 Git；跳过远程拉取，继续重建本地完整交付物。'
    }

    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $npm) { $npm = Get-Command npm -ErrorAction SilentlyContinue }
    if (-not $npm) { throw '找不到 npm。请安装 Node.js 20+，并将其加入 PATH。' }

    Push-Location $source
    try {
        if (-not $SkipDependencies) { Invoke-NativeStep '安装锁定依赖' { & $npm.Source ci } }
        Invoke-NativeStep '运行自动测试' { & $npm.Source test }
        Invoke-NativeStep '构建舞台' { & $npm.Source run build }

        $privateRegistry = Join-Path $source 'assets-private\model-registry.private.json'
        $modelScreens = Join-Path $source 'docs\models'
        $canBuildPrivateDesktop = (Test-Path -LiteralPath $privateRegistry -PathType Leaf) -and (Test-Path -LiteralPath $modelScreens -PathType Container)
        if (-not $SkipAcceptance -and $canBuildPrivateDesktop) {
            Invoke-NativeStep '运行四模型真实浏览器验收' { & $npm.Source run acceptance }
        }
        elseif (-not $SkipAcceptance) {
            Write-Warning '未检测到本机私有注册表或模型验收截图；公开克隆环境跳过私有浏览器验收，不会伪报通过。'
        }

        Invoke-NativeStep '生成交付压缩包' { & $npm.Source run package }
        if ($canBuildPrivateDesktop) {
            $previousTarget = $env:ANON_DESKTOP_RELEASE_ROOT
            try {
                $env:ANON_DESKTOP_RELEASE_ROOT = $root
                Invoke-NativeStep '安全同步桌面完整交付物' { & $npm.Source run 'desktop:package' }
            }
            finally { $env:ANON_DESKTOP_RELEASE_ROOT = $previousTarget }
        }
        else {
            Write-Warning '缺少本机私有配置，因此保留仓库中已发布的 EXE 与运行文件，不生成私有桌面包。'
        }
    }
    finally { Pop-Location }

    $contract = Get-Content -LiteralPath (Join-Path $root 'managed-files.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $missing = @($contract.requiredFiles | Where-Object { -not (Test-Path -LiteralPath (Join-Path $root $_) -PathType Leaf) })
    if ($missing.Count -gt 0) { throw "全量更新后仍缺少受管文件：$($missing -join ', ')" }

    & (Join-Path $PSScriptRoot 'audit-public-tree.ps1')
    if ($LASTEXITCODE -ne 0) { throw '公开边界审计失败。' }

    $shortcutPath = Join-Path (Split-Path -Parent $root) '爱音Live2D.lnk'
    $exePath = Join-Path $root '爱音Live2D.exe'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $exePath
    $shortcut.WorkingDirectory = $root
    $shortcut.IconLocation = "$exePath,0"
    $shortcut.Description = '安装或启动爱音 Live2D 后端并打开四模型舞台'
    $shortcut.Save()

    Write-Host "`n爱音 Live2D $($version.version) 全量更新完成。" -ForegroundColor Green
    if (-not $SkipLaunch) {
        Start-Process -FilePath $exePath -WorkingDirectory $root
        Write-Host '已启动最新安装器；舞台就绪后会自动打开浏览器。'
    }
}
finally {
    Stop-Transcript | Out-Null
}

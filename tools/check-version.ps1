[CmdletBinding()]
param(
    [switch]$Json,
    [switch]$NoFetch
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$versionPath = Join-Path $root 'version.json'

if (-not (Test-Path -LiteralPath $versionPath -PathType Leaf)) {
    throw "缺少版本文件：$versionPath"
}

$local = Get-Content -LiteralPath $versionPath -Raw -Encoding UTF8 | ConvertFrom-Json
$result = [ordered]@{
    status = 'local-only'
    localVersion = [string]$local.version
    remoteVersion = $null
    updateAvailable = $false
    repository = [string]$local.repository
    branch = $null
    message = '当前目录尚未连接可读取的 Git 远程版本。'
}

$git = Get-Command git.exe -ErrorAction SilentlyContinue
if (-not $git) { $git = Get-Command git -ErrorAction SilentlyContinue }

if ($git -and (Test-Path -LiteralPath (Join-Path $root '.git'))) {
    Push-Location $root
    try {
        $remotes = @(& $git.Source -c "safe.directory=$root" remote)
        if ($remotes -contains 'origin') {
            if (-not $NoFetch) {
                & $git.Source -c "safe.directory=$root" fetch --quiet origin
                if ($LASTEXITCODE -ne 0) { throw '无法从 origin 获取版本信息。' }
            }
            $symbolic = (& $git.Source -c "safe.directory=$root" for-each-ref '--format=%(symref:short)' refs/remotes/origin/HEAD | Select-Object -First 1)
            $branch = if ($symbolic -match '^origin/(.+)$') { $Matches[1] } else { 'main' }
            & $git.Source -c "safe.directory=$root" show-ref --verify --quiet "refs/remotes/origin/$branch"
            if ($LASTEXITCODE -eq 0) {
                $spec = 'origin/{0}:version.json' -f $branch
                $remoteText = (& $git.Source -c "safe.directory=$root" show $spec) -join "`n"
            }
            if ($remoteText) {
                $remote = $remoteText | ConvertFrom-Json
                $localVersion = [version]$local.version
                $remoteVersion = [version]$remote.version
                $available = $remoteVersion -gt $localVersion
                $result.status = if ($available) { 'update-available' } elseif ($remoteVersion -eq $localVersion) { 'up-to-date' } else { 'local-newer' }
                $result.remoteVersion = [string]$remote.version
                $result.updateAvailable = $available
                $result.branch = $branch
                $result.message = if ($available) { "发现新版本 $($remote.version)。" } elseif ($remoteVersion -eq $localVersion) { '当前已是最新版本。' } else { '本地版本高于远程版本。' }
            }
        }
    }
    finally {
        Pop-Location
    }
}

if ($Json) {
    $result | ConvertTo-Json -Depth 4
}
else {
    Write-Host "爱音 Live2D 本地版本：$($result.localVersion)"
    if ($result.remoteVersion) { Write-Host "远程版本：$($result.remoteVersion)" }
    Write-Host $result.message
}

if ($result.updateAvailable) { exit 10 }
exit 0

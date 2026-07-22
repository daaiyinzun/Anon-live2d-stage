[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$git = Get-Command git.exe -ErrorAction SilentlyContinue
if (-not $git) { $git = Get-Command git -ErrorAction SilentlyContinue }

$relativeFiles = @()
if ($git -and (Test-Path -LiteralPath (Join-Path $root '.git'))) {
    Push-Location $root
    try {
        $relativeFiles = @(& $git.Source -c "safe.directory=$root" ls-files)
        if ($LASTEXITCODE -ne 0) { throw 'git ls-files 执行失败。' }
    }
    finally { Pop-Location }
}
else {
    $relativeFiles = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force | ForEach-Object {
        $_.FullName.Substring($root.Length + 1).Replace('\', '/')
    } | Where-Object {
        $_ -notmatch '(^|/)(\.git|node_modules|\.npm-cache|\.package-staging|\.desktop-staging|\.local-update|assets-private)(/|$)' -and
        $_ -notmatch '(^|/)docs/models/' -and
        $_ -notmatch 'private-preview' -and
        $_ -notmatch '\.lnk$'
    })
}

$errors = New-Object System.Collections.Generic.List[string]
$forbiddenPath = '(?i)(^|/)(assets-private|docs/models)(/|$)|private-preview|\.lnk$|\.(moc3?|mtn|exp\.json)$'
foreach ($relative in $relativeFiles) {
    $normalized = $relative.Replace('\', '/')
    if ($normalized -match $forbiddenPath) {
        $errors.Add("禁止发布的路径：$normalized")
    }
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
foreach ($relative in $relativeFiles | Where-Object { $_ -match '(?i)\.zip$' }) {
    $full = Join-Path $root $relative
    $archive = [IO.Compression.ZipFile]::OpenRead($full)
    try {
        foreach ($entry in $archive.Entries) {
            $entryName = $entry.FullName.Replace('\', '/')
            if ($entryName -match $forbiddenPath) {
                $errors.Add("压缩包含禁止发布的路径：$relative -> $entryName")
            }
        }
    }
    finally { $archive.Dispose() }
}

$textExtensions = @('.md','.json','.jsonl','.ts','.js','.mjs','.cjs','.css','.html','.yml','.yaml','.ps1','.cmd','.cs','.txt','.toml','.xml')
$privatePathPatterns = @(
    ('C:' + '\\Users\\' + 'Acer'),
    ('C:' + '/Users/' + 'Acer'),
    ('E:' + '\\Documents\\' + 'cyrene-agent-lab'),
    ('github_' + 'pat_'),
    ('gh' + 'p_'),
    ('BEGIN ' + 'PRIVATE KEY')
)
foreach ($relative in $relativeFiles) {
    $full = Join-Path $root $relative
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { continue }
    if ($textExtensions -notcontains [IO.Path]::GetExtension($full).ToLowerInvariant()) { continue }
    if ($relative.Replace('\', '/') -eq 'tools/audit-public-tree.ps1') { continue }
    $content = Get-Content -LiteralPath $full -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
    foreach ($pattern in $privatePathPatterns) {
        if ($content -like "*$pattern*") {
            $errors.Add("疑似私有路径或密钥出现在：$relative")
            break
        }
    }
}

if ($errors.Count -gt 0) {
    $errors | ForEach-Object { Write-Error $_ }
    throw "公开边界审计失败，共 $($errors.Count) 项。"
}

Write-Host "公开边界审计通过：检查 $($relativeFiles.Count) 个候选文件，未发现私有模型路径、模型字节扩展、快捷方式或密钥。"

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Premise,

    [int]$Count = 1,

    [string]$StartEP = '',

    [Parameter(Mandatory = $true)]
    [string]$SeriesDir,

    [string]$Style = '',

    [int]$EpSeconds = 36,

    [int]$ShotSeconds = 6,

    [string]$PlanFile = '',

    [string]$ModelConfigFile = '',

    [string]$ModelProfile = '',

    [ValidateSet('all', 'script', 'assets', 'image', 'video')]
    [string]$Stage = 'all',

    [switch]$FromWorkbench
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-FakeText {
    param([string]$Path, [string]$Text)
    $dir = Split-Path -Parent $Path
    if ($dir) {
        [void][System.IO.Directory]::CreateDirectory($dir)
    }
    [System.IO.File]::WriteAllText($Path, $Text, $utf8)
}

[void][System.IO.Directory]::CreateDirectory($SeriesDir)
$existing = @(
    Get-ChildItem -LiteralPath $SeriesDir -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^EP\d+$' } |
        Sort-Object { [int]$_.Name.Substring(2) }
)
$startNumber = if ($StartEP) {
    [int]($StartEP -replace '^EP', '')
}
elseif ($existing.Count -gt 0) {
    [int]$existing[-1].Name.Substring(2) + 1
}
else {
    1
}

for ($index = 0; $index -lt $Count; $index++) {
    $number = $startNumber + $index
    $episodeId = 'EP' + $number.ToString('000')
    [Console]::WriteLine('===== ' + $episodeId)
    [Console]::WriteLine('[ep] fake generation ' + $episodeId)
    Start-Sleep -Milliseconds 1200

    $failAt = [string]$env:FAKE_PIPELINE_FAIL_EP
    if ($failAt -and ($failAt -eq $episodeId -or $failAt -eq [string]$number)) {
        [Console]::Error.WriteLine('[fatal] fake failure at ' + $episodeId)
        exit 1
    }

    $episodeDir = Join-Path $SeriesDir $episodeId
    [void][System.IO.Directory]::CreateDirectory($episodeDir)
    if ($Stage -eq 'script') {
        foreach ($name in @('角色资产.md', '图片提示词.md', '视频提示词.md', '校验报告.md', 'manifest.json', '.done')) {
            Remove-Item -LiteralPath (Join-Path $episodeDir $name) -Force -ErrorAction SilentlyContinue
        }
    }
    elseif ($Stage -eq 'assets') {
        foreach ($name in @('图片提示词.md', '视频提示词.md', '校验报告.md', 'manifest.json', '.done')) {
            Remove-Item -LiteralPath (Join-Path $episodeDir $name) -Force -ErrorAction SilentlyContinue
        }
    }
    elseif ($Stage -eq 'image') {
        foreach ($name in @('视频提示词.md', '校验报告.md', 'manifest.json', '.done')) {
            Remove-Item -LiteralPath (Join-Path $episodeDir $name) -Force -ErrorAction SilentlyContinue
        }
    }
    $title = 'Fake Episode ' + $number
    [Console]::WriteLine('[stage] ' + $Stage + ' ' + $episodeId)
    if (@('all', 'script') -contains $Stage) {
        Write-FakeText (Join-Path $episodeDir '剧本.md') ('# ' + $episodeId + ' ' + $title + "`n")
    }
    if (@('all', 'assets') -contains $Stage) {
        Write-FakeText (Join-Path $episodeDir '角色资产.md') ('# Fake assets ' + $episodeId + "`n")
    }
    if (@('all', 'image') -contains $Stage) {
        Write-FakeText (Join-Path $episodeDir '图片提示词.md') ('# Fake image ' + $episodeId + "`n")
    }
    if (@('all', 'video') -contains $Stage) {
        Write-FakeText (Join-Path $episodeDir '视频提示词.md') ('# Fake video ' + $episodeId + "`n")
        Write-FakeText (Join-Path $episodeDir '校验报告.md') ('# Fake validation ' + $episodeId + "`n`n0 fatal errors`n")
    }
    $scenes = [Math]::Max(2, [Math]::Min(6, [int][Math]::Round($EpSeconds / $ShotSeconds)))
    $stageState = [ordered]@{
        version = 1
        title = $title
        stateBefore = 'Fake state before.'
        stages = [ordered]@{
            script = [ordered]@{ status = $(if (@('all', 'script', 'assets', 'image', 'video') -contains $Stage) { 'done' } else { 'pending' }); at = (Get-Date).ToString('o') }
            assets = [ordered]@{ status = $(if (@('all', 'assets', 'image', 'video') -contains $Stage) { 'done' } else { 'pending' }); at = (Get-Date).ToString('o') }
            image = [ordered]@{ status = $(if (@('all', 'image', 'video') -contains $Stage) { 'done' } else { 'pending' }); at = (Get-Date).ToString('o') }
            video = [ordered]@{ status = $(if (@('all', 'video') -contains $Stage) { 'done' } else { 'pending' }); at = (Get-Date).ToString('o') }
        }
        updatedAt = (Get-Date).ToString('o')
    }
    Write-FakeText (Join-Path $episodeDir '.stage.json') (($stageState | ConvertTo-Json -Depth 10) + "`n")
    if (@('all', 'video') -contains $Stage) {
        $manifest = [ordered]@{
            id = $episodeId
            title = $title
            epSeconds = $EpSeconds
            duration = $scenes * $ShotSeconds
            scenes = $scenes
            shotSeconds = $ShotSeconds
            style = $Style
            generatedAt = (Get-Date).ToString('o')
            modelProfile = $ModelProfile
            models = [ordered]@{ story = 'fake'; image = 'fake'; video = 'fake' }
            validation = 'passed'
        }
        Write-FakeText (Join-Path $episodeDir 'manifest.json') (($manifest | ConvertTo-Json -Depth 10) + "`n")
        Write-FakeText (Join-Path $episodeDir '.done') ((Get-Date).ToString('o') + "`n")
    }
    [Console]::WriteLine('[done] ' + $episodeId + ' fake')
}

exit 0

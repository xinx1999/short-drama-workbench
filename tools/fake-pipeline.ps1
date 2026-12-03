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
    $title = 'Fake Episode ' + $number
    Write-FakeText (Join-Path $episodeDir '剧本.md') ('# Fake script ' + $episodeId + "`n")
    Write-FakeText (Join-Path $episodeDir '图片提示词.md') ('# Fake image ' + $episodeId + "`n")
    Write-FakeText (Join-Path $episodeDir '视频提示词.md') ('# Fake video ' + $episodeId + "`n")
    Write-FakeText (Join-Path $episodeDir '校验报告.md') ('# Fake validation ' + $episodeId + "`n`n0 fatal errors`n")
    $scenes = [Math]::Max(2, [Math]::Min(6, [int][Math]::Round($EpSeconds / $ShotSeconds)))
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
    [Console]::WriteLine('[done] ' + $episodeId + ' fake')
}

exit 0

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

    [string]$ModelConfigFile = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$script:ScriptRoot = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:TempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('shortdrama-' + [Guid]::NewGuid().ToString('N'))
$script:NodeExe = $null
$script:ModelCli = if ($env:SHORTDRAMA_MODEL_CLI) {
    [System.IO.Path]::GetFullPath($env:SHORTDRAMA_MODEL_CLI)
}
else {
    Join-Path $script:ScriptRoot 'ui\model-cli.js'
}
$script:Validator = if ($env:SHORTDRAMA_VALIDATOR) {
    [System.IO.Path]::GetFullPath($env:SHORTDRAMA_VALIDATOR)
}
else {
    Join-Path $script:ScriptRoot 'ui\validate.js'
}
$script:Archive = $null
$script:SeriesName = ''
$script:ModelConfigFile = ''

[Console]::OutputEncoding = $script:Utf8NoBom
$OutputEncoding = $script:Utf8NoBom

function Write-Utf8 {
    param([string]$Path, [string]$Text)
    $dir = Split-Path -Parent $Path
    if ($dir) {
        [void][System.IO.Directory]::CreateDirectory($dir)
    }
    [System.IO.File]::WriteAllText($Path, [string]$Text, $script:Utf8NoBom)
}

function Write-TextAtomic {
    param([string]$Path, [string]$Text)
    $dir = Split-Path -Parent $Path
    if ($dir) {
        [void][System.IO.Directory]::CreateDirectory($dir)
    }
    $tmp = $Path + '.tmp-' + [Guid]::NewGuid().ToString('N')
    [System.IO.File]::WriteAllText($tmp, [string]$Text, $script:Utf8NoBom)
    $bak = ''
    if (Test-Path -LiteralPath $Path) {
        $bak = $Path + '.bak-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
        Move-Item -LiteralPath $Path -Destination $bak -Force
    }
    try {
        Move-Item -LiteralPath $tmp -Destination $Path -Force
    }
    catch {
        if ($bak -and (Test-Path -LiteralPath $bak)) {
            Move-Item -LiteralPath $bak -Destination $Path -Force -ErrorAction SilentlyContinue
        }
        throw
    }
}

function ConvertTo-Hashtable {
    param($Value)
    if ($null -eq $Value) {
        return $null
    }
    if ($Value -is [System.Collections.IDictionary]) {
        $result = [ordered]@{}
        foreach ($key in @($Value.Keys)) {
            $result[$key] = ConvertTo-Hashtable $Value[$key]
        }
        return $result
    }
    if ($Value -is [System.Management.Automation.PSCustomObject]) {
        $result = [ordered]@{}
        foreach ($property in @($Value.PSObject.Properties)) {
            $result[$property.Name] = ConvertTo-Hashtable $property.Value
        }
        return $result
    }
    if ($Value -is [System.Collections.IEnumerable] -and -not ($Value -is [string])) {
        $items = @()
        foreach ($item in $Value) {
            $items += ,(ConvertTo-Hashtable $item)
        }
        return ,$items
    }
    return $Value
}

function Get-Text {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) {
        return ''
    }
    return [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
}

function Get-EpisodeNumber {
    param([string]$Id)
    if ($Id -match '^EP(\d+)$') {
        return [int]$Matches[1]
    }
    return 0
}

function Get-EpisodeId {
    param([int]$Number)
    return 'EP' + $Number.ToString('000')
}

function Get-Slug {
    param([string]$Text)
    $slug = ([string]$Text).ToUpperInvariant() -replace '[^A-Z0-9]+', '-'
    $slug = $slug.Trim('-')
    if (-not $slug -or $slug -match '^(NAME|ID|SHORTNAME|PLACEHOLDER|UPPERCASE|CONCRETE-NAME)$') {
        $sha = [System.Security.Cryptography.SHA1]::Create()
        try {
            $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes([string]$Text))
            $slug = 'X' + (($bytes[0..2] | ForEach-Object { $_.ToString('X2') }) -join '')
        }
        finally {
            $sha.Dispose()
        }
    }
    if ($slug.Length -gt 28) {
        $slug = $slug.Substring(0, 28).Trim('-')
    }
    return $slug
}

function Get-NormalizedName {
    param([string]$Text)
    return (([string]$Text).Trim().ToLowerInvariant())
}

function Get-StateBefore {
    param($Archive, [string]$EpisodeId)
    $number = Get-EpisodeNumber $EpisodeId
    $candidates = @(
        @($Archive.episodes) |
            Where-Object { $_ -and $_.id -and (Get-EpisodeNumber $_.id) -lt $number -and $_.stateAfter } |
            Sort-Object { Get-EpisodeNumber $_.id }
    )
    if ($candidates.Count -gt 0) {
        return [string]$candidates[-1].stateAfter
    }
    if ($Archive.initialState) {
        return [string]$Archive.initialState
    }
    if ($Archive.state) {
        return [string]$Archive.state
    }
    return 'Series start.'
}

function Get-LatestState {
    param($Archive)
    $episodes = @(
        @($Archive.episodes) |
            Where-Object { $_ -and $_.id -and $_.stateAfter } |
            Sort-Object { Get-EpisodeNumber $_.id }
    )
    if ($episodes.Count -gt 0) {
        return [string]$episodes[-1].stateAfter
    }
    if ($Archive.initialState) {
        return [string]$Archive.initialState
    }
    if ($Archive.state) {
        return [string]$Archive.state
    }
    return 'Series start.'
}

function Get-NextEpisodeNumber {
    param([string]$Directory, $Archive)
    $max = 0
    foreach ($episode in @($Archive.episodes)) {
        if ($episode -and $episode.id) {
            $max = [Math]::Max($max, (Get-EpisodeNumber $episode.id))
        }
    }
    if (Test-Path -LiteralPath $Directory) {
        foreach ($item in @(Get-ChildItem -LiteralPath $Directory -Directory -ErrorAction SilentlyContinue)) {
            if ($item.Name -match '^EP(\d+)$') {
                $max = [Math]::Max($max, [int]$Matches[1])
            }
        }
    }
    return $max + 1
}

function Clip-Text {
    param([string]$Text, [int]$MaxLength)
    $value = [string]$Text
    if ($value.Length -le $MaxLength) {
        return $value
    }
    $head = [int][Math]::Floor($MaxLength * 0.65)
    $tail = $MaxLength - $head
    return $value.Substring(0, $head) + "`n...`n" + $value.Substring($value.Length - $tail)
}

function Clean-ModelText {
    param([string]$Text)
    $value = [string]$Text
    $value = $value -replace '```[A-Za-z0-9_-]*', ''
    $value = $value -replace '```', ''
    return $value.Trim()
}

function Quote-Argument {
    param([string]$Value)
    return '"' + (([string]$Value) -replace '"', '\"') + '"'
}

function Invoke-ProcessCapture {
    param(
        [string]$FileName,
        [string]$Arguments,
        [hashtable]$Environment,
        [int]$TimeoutMs = 300000
    )
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = $FileName
    $startInfo.Arguments = $Arguments
    $startInfo.WorkingDirectory = $script:ScriptRoot
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.StandardOutputEncoding = $script:Utf8NoBom
    $startInfo.StandardErrorEncoding = $script:Utf8NoBom
    if ($Environment) {
        foreach ($key in @($Environment.Keys)) {
            $startInfo.EnvironmentVariables[$key] = [string]$Environment[$key]
        }
    }

    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $startInfo
    try {
        [void]$process.Start()
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit($TimeoutMs)) {
            try { $process.Kill() } catch { }
            return [pscustomobject]@{
                ExitCode = -1
                StdOut = ''
                StdErr = '进程执行超时'
                TimedOut = $true
            }
        }
        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            StdOut = $stdoutTask.Result
            StdErr = $stderrTask.Result
            TimedOut = $false
        }
    }
    catch {
        return [pscustomobject]@{
            ExitCode = -1
            StdOut = ''
            StdErr = $_.Exception.Message
            TimedOut = $false
        }
    }
    finally {
        $process.Dispose()
    }
}

function Invoke-ModelText {
    param(
        [string]$Role,
        [string]$Prompt,
        [int]$NumPredict = 800,
        [int]$Attempts = 3,
        [int]$TimeoutMs = 300000
    )
    $promptFile = Join-Path $script:TempRoot ($Role + '-' + [Guid]::NewGuid().ToString('N') + '.txt')
    Write-Utf8 $promptFile $Prompt
    $lastError = ''
    try {
        for ($attempt = 1; $attempt -le $Attempts; $attempt++) {
            $arguments = (Quote-Argument $script:ModelCli) + ' ' + $Role + ' ' + $NumPredict + ' ' + (Quote-Argument $promptFile)
            $environment = @{}
            if ($script:ModelConfigFile) {
                $environment['SHORTDRAMA_MODEL_CONFIG'] = $script:ModelConfigFile
            }
            $result = Invoke-ProcessCapture -FileName $script:NodeExe -Arguments $arguments -Environment $environment -TimeoutMs $TimeoutMs
            $output = Clean-ModelText $result.StdOut
            if ($result.ExitCode -eq 0 -and $output.Length -gt 0) {
                return $output
            }
            $errorLines = @(
                ([string]$result.StdErr) -split "`r?`n" |
                    Where-Object { $_.Trim() } |
                    Select-Object -Last 8
            )
            $lastError = '退出码 ' + $result.ExitCode
            if ($result.TimedOut) {
                $lastError += '（超时）'
            }
            if ($errorLines.Count -gt 0) {
                $lastError += '：' + ($errorLines -join ' | ')
            }
            [Console]::Error.WriteLine('[retry] ' + $Role + ' 第 ' + $attempt + '/' + $Attempts + ' 次失败：' + $lastError)
            if ($attempt -lt $Attempts) {
                Start-Sleep -Seconds $attempt
            }
        }
    }
    finally {
        Remove-Item -LiteralPath $promptFile -Force -ErrorAction SilentlyContinue
    }
    throw ('模型调用失败（' + $Role + '）：' + $lastError)
}

function Invoke-Validator {
    param(
        [string]$StageDir,
        [int]$EpSecondsValue,
        [int]$ShotSecondsValue,
        [int]$SceneCountValue
    )
    if (-not (Test-Path -LiteralPath $script:Validator)) {
        throw '缺少校验器：' + $script:Validator
    }
    $arguments = (Quote-Argument $script:Validator) + ' ' +
        (Quote-Argument $script:SeriesDir) + ' ' +
        (Quote-Argument $StageDir) + ' ' +
        $EpSecondsValue + ' ' + $ShotSecondsValue + ' ' + $SceneCountValue
    $result = Invoke-ProcessCapture -FileName $script:NodeExe -Arguments $arguments -TimeoutMs 60000
    if ($result.ExitCode -ne 0) {
        $detail = @(
            ([string]$result.StdOut) -split "`r?`n" |
                Where-Object { $_.Trim() } |
                Select-Object -Last 8
        ) -join ' | '
        if (-not $detail) {
            $detail = ([string]$result.StdErr).Trim()
        }
        throw ('产物校验失败：' + $detail)
    }
    return $result
}

function Get-BibleText {
    param($Archive, [string]$StateBefore)
    $parts = @()
    $parts += 'Series title: ' + [string]$Archive.title
    $parts += 'Premise: ' + [string]$Archive.premise
    $parts += 'Style: ' + [string]$Archive.style
    $parts += 'State before this episode: ' + $StateBefore
    $recentEpisodes = @(
        @($Archive.episodes) |
            Where-Object { $_ -and $_.id } |
            Sort-Object { Get-EpisodeNumber $_.id } |
            Select-Object -Last 8
    )
    if ($recentEpisodes.Count -gt 0) {
        $parts += 'Recent episodes:'
        foreach ($episode in $recentEpisodes) {
            $parts += ('- ' + $episode.id + ' ' + [string]$episode.title + ': ' + [string]$episode.summary)
        }
    }
    $assets = @(@($Archive.assets) | Where-Object { $_ -and $_.id } | Select-Object -Last 20)
    if ($assets.Count -gt 0) {
        $parts += 'Locked visual assets:'
        foreach ($asset in $assets) {
            $parts += ('- ' + $asset.id + ' (' + $asset.kind + ', ' + [string]$asset.cn + '): ' + [string]$asset.facts)
        }
    }
    return ($parts -join "`n")
}

function Get-PlanLocations {
    param([string]$Text)
    if (-not $Text) {
        return @()
    }
    return @(
        $Text -split '[,，、/]' |
            ForEach-Object { $_.Trim() } |
            Where-Object { $_ }
    )
}

function Get-SceneToken {
    param([string]$Text, [string]$Fallback)
    $token = ([string]$Text).ToUpperInvariant() -replace '[^A-Z0-9 ]+', ' '
    $token = ($token -replace '\s+', ' ').Trim()
    if (-not $token) {
        return $Fallback
    }
    return $token
}

function Get-TimeToken {
    param([int]$SceneNumber)
    $times = @('NIGHT', 'NIGHT', 'DUSK', 'DAY')
    return $times[($SceneNumber - 1) % $times.Count]
}

function Normalize-Scene {
    param(
        [string]$Raw,
        [string]$EpisodeId,
        [int]$SceneNumber,
        [string]$Location,
        [string]$TimeOfDay
    )
    $text = Clean-ModelText $Raw
    $body = @()
    foreach ($line in @($text -split "`r?`n")) {
        $trimmed = $line.Trim()
        if (-not $trimmed) { continue }
        if ($trimmed -match '^#{1,6}\s+') { continue }
        if ($trimmed -match '^(?:INT|EXT)\s*[·.]') { continue }
        if ($trimmed -match '^(?:LOCATION|TIME|INT/EXT)\b') { continue }
        if ($trimmed -match '^(?:TITLE|CAST|LOCATIONS|PROPS|HOOK|STATE)\s*:') { continue }
        $body += $trimmed
    }

    $cleanLines = @()
    foreach ($line in $body) {
        $value = $line.Trim()
        if (-not $value) { continue }
        if ($value -match '\b(?:LOCATION|TIME|INT/EXT|PLACEHOLDER|CONCRETE_NAME|UPPERCASE|SHORTNAME)\b') {
            continue
        }
        if ($value -match '^\[.*\]$') {
            $cleanLines += $value
        }
        elseif ($value -match '^[A-Z][A-Z0-9 _-]{1,30}\s*(?:\([^)]*\))?\s*:') {
            $cleanLines += $value
        }
        else {
            $cleanLines += ('[' + ($value.Trim('[', ']')) + ']')
        }
    }

    while ($cleanLines.Count -lt 3) {
        $cleanLines += '[The scene holds on the moment as the situation changes.]'
    }
    if ($cleanLines.Count -gt 6) {
        $cleanLines = @($cleanLines[0..5])
    }

    $heading = '## ' + $EpisodeId + '-SC' + $SceneNumber.ToString('000') + ' INT · ' + $Location + ' · ' + $TimeOfDay
    return $heading + "`n" + ($cleanLines -join "`n")
}

function Get-SceneSpeakers {
    param([string]$SceneText)
    $speakers = @()
    foreach ($match in [regex]::Matches($SceneText, '(?m)^([A-Z][A-Z0-9 _-]{1,30})\s*(?:\([^)]*\))?\s*:')) {
        $speakers += $match.Groups[1].Value.Trim()
    }
    return @($speakers | Select-Object -Unique)
}

function Get-SceneDialogue {
    param([string]$SceneText)
    $lines = @()
    foreach ($line in @($SceneText -split "`r?`n")) {
        if ($line -match '^([A-Z][A-Z0-9 _-]{1,30})\s*(?:\([^)]*\))?\s*:\s*(.+)$') {
            $lines += ($Matches[1] + ': ' + $Matches[2])
        }
    }
    return @($lines)
}

function Find-Asset {
    param($Archive, [string]$Kind, [string]$Cn, [string]$En)
    $wanted = @(
        (Get-NormalizedName $Cn),
        (Get-NormalizedName $En)
    ) | Where-Object { $_ }
    foreach ($asset in @($Archive.assets)) {
        if (-not $asset -or $asset.kind -ne $Kind) { continue }
        $names = @($asset.cn, $asset.en) + @($asset.aliases)
        foreach ($name in $names) {
            if ($name -and ($wanted -contains (Get-NormalizedName $name))) {
                return $asset
            }
        }
    }
    return $null
}

function New-Asset {
    param($Archive, [string]$Kind, [string]$Cn, [string]$En, [string]$Facts)
    $existing = Find-Asset $Archive $Kind $Cn $En
    if ($existing) {
        if ($Facts -and -not $existing.facts) { $existing.facts = $Facts }
        if ($En -and -not $existing.en) { $existing.en = $En }
        if ($Cn -and -not $existing.cn) { $existing.cn = $Cn }
        return $existing
    }
    $used = @{}
    foreach ($asset in @($Archive.assets)) {
        if ($asset -and $asset.id) { $used[$asset.id] = $true }
    }
    $base = 'IMG-' + $Kind + '-' + (Get-Slug ($(if ($En) { $En } else { $Cn })))
    $id = $base
    $suffix = 2
    while ($used.ContainsKey($id)) {
        $id = $base + '-' + $suffix
        $suffix++
    }
    $asset = [ordered]@{
        id = $id
        kind = $Kind
        cn = $Cn
        en = $En
        aliases = @()
        facts = $Facts
        body = ''
        firstEp = ''
        lastEp = ''
    }
    $Archive.assets = @($Archive.assets) + $asset
    return $asset
}

function Get-AssetEntries {
    param([string]$ScriptText, $Plan, [string]$EpisodeId)
    $prompt = @"
Read this short-drama episode script and extract only the visual assets needed for continuity.
Output 1-8 lines, one asset per line, exactly:
ASSET|CHAR|Chinese name or English name|ENGLISH NAME|permanent visual facts in English
ASSET|LOC|Chinese name or English name|ENGLISH LOCATION|fixed spatial anchors in English
ASSET|PROP|Chinese name or English name|ENGLISH PROP|shape, material, condition and scale in English
Use real names from the script. Never use UPPERCASE_ID, NAME, PLACEHOLDER or other template words. No prose, headings, bullets or code fences.

Script:
$ScriptText
"@
    $raw = ''
    try {
        $raw = Invoke-ModelText -Role 'assetlist' -Prompt $prompt -NumPredict 700 -Attempts 2
    }
    catch {
        [Console]::Error.WriteLine('[warn] 资产清单模型失败，改用脚本解析：' + $_.Exception.Message)
    }
    $entries = @()
    foreach ($line in @($raw -split "`r?`n")) {
        $value = $line.Trim()
        if ($value -notmatch '^\s*-?\s*ASSET\s*\|') { continue }
        $parts = @($value -split '\|')
        if ($parts.Count -lt 4) { continue }
        $kind = $parts[1].Trim().ToUpperInvariant()
        if (@('CHAR', 'LOC', 'PROP') -notcontains $kind) { continue }
        if ($parts.Count -ge 5) {
            $cn = $parts[2].Trim()
            $en = $parts[3].Trim()
            $facts = ($parts[4..($parts.Count - 1)] -join '|').Trim()
        }
        else {
            $cn = $parts[2].Trim()
            $en = $cn
            $facts = ($parts[3..($parts.Count - 1)] -join '|').Trim()
        }
        if (-not $cn) { $cn = $en }
        if (-not $en) { $en = $cn }
        if (-not $cn -or -not $en) { continue }
        $entries += [ordered]@{ kind = $kind; cn = $cn; en = $en; facts = $facts }
    }

    if ($entries.Count -eq 0) {
        foreach ($speaker in @(Get-SceneSpeakers $ScriptText)) {
            $entries += [ordered]@{
                kind = 'CHAR'
                cn = $speaker
                en = $speaker
                facts = 'Permanent identity anchor, consistent face, build, hair and one outfit; keep the same person across every shot.'
            }
        }
        foreach ($location in @([regex]::Matches($ScriptText, '(?m)^##\s+EP\d+-SC\d+\s+(?:INT|EXT)\s*·\s*([^·]+)\s*·') | ForEach-Object { $_.Groups[1].Value.Trim() } | Select-Object -Unique)) {
            $entries += [ordered]@{
                kind = 'LOC'
                cn = $location
                en = $location
                facts = 'Empty location plate with fixed spatial anchors, consistent architecture, materials and relative positions.'
            }
        }
    }

    if ($entries.Count -eq 0) {
        $entries += [ordered]@{
            kind = 'CHAR'
            cn = 'LEAD'
            en = 'LEAD'
            facts = 'Consistent lead character identity, one outfit, stable face and build across every shot.'
        }
    }
    return @($entries)
}

function Get-AssetBody {
    param($Asset, [string]$StyleValue)
    if ($Asset.body) {
        return [string]$Asset.body
    }
    $kindText = switch ($Asset.kind) {
        'CHAR' { 'character reference sheet' }
        'LOC' { 'empty location plate' }
        default { 'prop reference sheet' }
    }
    $prompt = @"
Create one production-ready $kindText prompt body in English for AI short-drama continuity.
Asset: $($Asset.en) ($($Asset.cn))
Locked facts: $($Asset.facts)
Style: $StyleValue
One flowing paragraph, 60-100 words, no headings, no lists, no labels, no placeholders. Include identity or fixed anchors, materials, light and exclusions.
"@
    try {
        $body = Invoke-ModelText -Role 'image' -Prompt $prompt -NumPredict 500 -Attempts 2
    }
    catch {
        $body = ''
    }
    if (-not $body) {
        if ($Asset.kind -eq 'CHAR') {
            $body = 'A consistent character reference for ' + $Asset.en + ': ' + $Asset.facts + ' Same face, build, hair and outfit in every shot; neutral background, no text.'
        }
        elseif ($Asset.kind -eq 'LOC') {
            $body = 'An empty location plate for ' + $Asset.en + ': ' + $Asset.facts + ' Fixed architecture and relative positions, no people, no text.'
        }
        else {
            $body = 'A clean prop reference for ' + $Asset.en + ': ' + $Asset.facts + ' One condition, neutral background, no hands, no text.'
        }
    }
    $Asset.body = $body.Trim()
    return [string]$Asset.body
}

function Get-SceneAssets {
    param([string]$SceneText, $Archive)
    $selected = @()
    $sceneLower = $SceneText.ToLowerInvariant()
    foreach ($asset in @($Archive.assets)) {
        if (-not $asset -or -not $asset.id) { continue }
        $names = @($asset.en, $asset.cn) + @($asset.aliases)
        $matched = $false
        foreach ($name in $names) {
            if ($name -and $sceneLower.Contains(([string]$name).ToLowerInvariant())) {
                $matched = $true
                break
            }
        }
        if ($matched) {
            $selected += $asset
        }
    }
    return @($selected | Select-Object -First 8)
}

function Get-AssetFactsText {
    param($Assets)
    $parts = @()
    foreach ($asset in @($Assets)) {
        if ($asset) {
            $parts += ($asset.id + ' (' + $asset.en + '): ' + $asset.facts)
        }
    }
    return ($parts -join ' | ')
}

function Get-Keyframe {
    param(
        [string]$SceneText,
        [string]$ShotId,
        [string]$StyleValue,
        $SceneAssets
    )
    $assetFacts = Get-AssetFactsText $SceneAssets
    $prompt = @"
Create one frozen keyframe paragraph in English for a short-drama shot.
Shot ID: $ShotId
Style: $StyleValue
Scene:
$SceneText
Locked assets:
$assetFacts
One instant only: framing, space geography, each on-screen person's position, facing, posture, gaze, hands and held objects, one static performance signal, light, no text, no before/after, no camera movement. 70-110 words, one paragraph, no labels or bullets.
"@
    try {
        $frame = Invoke-ModelText -Role 'image' -Prompt $prompt -NumPredict 600 -Attempts 2
    }
    catch {
        $frame = ''
    }
    if (-not $frame) {
        $frame = 'A cinematic keyframe for ' + $ShotId + '. ' + (Clip-Text $SceneText 360) + ' Locked assets: ' + $assetFacts + ' Fixed composition, readable spatial geography, one frozen instant, no text overlays.'
    }
    return $frame.Trim()
}

function Parse-VideoResponse {
    param([string]$Raw)
    $description = ''
    $soundscape = ''
    $mode = ''
    foreach ($line in @($Raw -split "`r?`n")) {
        $value = $line.Trim()
        if (-not $value) { continue }
        if ($value -match '^(?:>\s*)?integrated_multimodal_description\s*:\s*(.*)$') {
            $mode = 'description'
            $description = $Matches[1].Trim()
            continue
        }
        if ($value -match '^(?:>\s*)?overall_soundscape\s*:\s*(.*)$') {
            $mode = 'soundscape'
            $soundscape = $Matches[1].Trim()
            continue
        }
        if ($value -match '^(?:>\s*)?non_diegetic_music\s*:') {
            $mode = ''
            continue
        }
        if ($mode -eq 'description') {
            $description += ' ' + $value
        }
        elseif ($mode -eq 'soundscape') {
            $soundscape += ' ' + $value
        }
    }
    return [pscustomobject]@{
        Description = ($description -replace '\s+', ' ').Trim()
        Soundscape = ($soundscape -replace '\s+', ' ').Trim()
    }
}

function Get-VideoPrompt {
    param(
        [string]$SceneText,
        [string]$Keyframe,
        [string]$ShotId,
        [string]$StyleValue
    )
    $dialogue = @(Get-SceneDialogue $SceneText)
    $dialogueText = if ($dialogue.Count -gt 0) { $dialogue -join "`n" } else { '(none)' }
    $prompt = @"
Write one standalone MiniMax H3 text-to-video prompt for a single short-drama shot.
Style: $StyleValue
Shot ID: $ShotId
Keyframe: $Keyframe
Scene:
$SceneText
Dialogue:
$dialogueText
Output exactly two lines:
integrated_multimodal_description: [Shot 1] <80-120 English words with one simple action, camera movement and an end state; if dialogue exists quote it inside <d>[English] ...</d>; declare no subtitles or text overlays>
overall_soundscape: <1-2 English sentences, ambience only, no dialogue>
"@
    try {
        $raw = Invoke-ModelText -Role 'video' -Prompt $prompt -NumPredict 700 -Attempts 2
        $parsed = Parse-VideoResponse $raw
    }
    catch {
        $parsed = [pscustomobject]@{ Description = ''; Soundscape = '' }
    }

    $description = $parsed.Description
    $soundscape = $parsed.Soundscape
    $description = $description -replace '\[Shot\s+\d+\]', '[Shot 1]'
    $description = [regex]::Replace($description, '<(?!d>|/d>)[^>]*>', '')
    if (-not $description -or $description -match '[\u4e00-\u9fa5]') {
        $plainScene = ($SceneText -replace '\[|\]', ' ' -replace '\s+', ' ').Trim()
        $description = '[Shot 1] Live-action ' + $StyleValue + ' short-drama shot. The camera holds on ' +
            (Clip-Text $plainScene 280) + ' The subject makes one clear move, the camera follows with a small push, ' +
            'and the shot ends on a changed expression and a held beat. No subtitles, captions or text overlays appear.'
    }
    if ($description -notmatch '\[Shot 1\]') {
        $description = '[Shot 1] ' + $description
    }
    if (-not $soundscape -or $soundscape -match '[\u4e00-\u9fa5]') {
        $soundscape = 'Close room tone and distant street ambience; no dialogue and no music.'
    }
    return [pscustomobject]@{
        Description = ($description -replace '\s+', ' ').Trim()
        Soundscape = ($soundscape -replace '\s+', ' ').Trim()
    }
}

function Get-Wrap {
    param(
        [string]$ScriptText,
        $Plan,
        [string]$StateBefore,
        [string]$EpisodeId
    )
    $lastScenes = @($ScriptText -split '(?m)(?=^##\s+EP\d+-SC\d+)' | Where-Object { $_ -match '^##\s+EP\d+-SC\d+' } | Select-Object -Last 2)
    $prompt = @"
You are closing one episode of a short-drama series. Read the actual generated episode and update the series bible.
Episode: $EpisodeId
State before this episode: $StateBefore
Plan hook: $($Plan.hook)
Plan ending state: $($Plan.state)
Actual last two scenes:
$($lastScenes -join "`n`n")
Full script:
$(Clip-Text $ScriptText 6000)
Output exactly three lines:
SUMMARY: <1-2 English sentences about what actually happens>
STATE: <1-2 English sentences describing the concrete ending situation the next episode continues from>
HOOK: <one unresolved English question or ironic promise>
"@
    try {
        $raw = Invoke-ModelText -Role 'story' -Prompt $prompt -NumPredict 500 -Attempts 2
        $summary = ''
        $state = ''
        $hook = ''
        foreach ($line in @($raw -split "`r?`n")) {
            if ($line -match '^\s*SUMMARY\s*:\s*(.+)$') { $summary = $Matches[1].Trim() }
            elseif ($line -match '^\s*STATE\s*:\s*(.+)$') { $state = $Matches[1].Trim() }
            elseif ($line -match '^\s*HOOK\s*:\s*(.+)$') { $hook = $Matches[1].Trim() }
        }
    }
    catch {
        $summary = ''
        $state = ''
        $hook = ''
    }
    if (-not $summary) {
        $plain = ($ScriptText -replace '(?m)^#.*$', '' -replace '\[|\]', ' ' -replace '\s+', ' ').Trim()
        $summary = Clip-Text $plain 260
    }
    if (-not $state) { $state = if ($Plan.state) { [string]$Plan.state } else { 'The episode ends with the situation changed and the next choice unresolved.' } }
    if (-not $hook) { $hook = if ($Plan.hook) { [string]$Plan.hook } else { 'What will the lead do next?' } }
    return [pscustomobject]@{ Summary = $summary; State = $state; Hook = $hook }
}

function Get-Plan {
    param([string]$EpisodeId, [string]$StateBefore, [int]$SceneCount)
    if ($script:PlanFileValue) {
        $rawPlan = Get-Text $script:PlanFileValue
        if (-not $rawPlan.Trim()) {
            throw 'PlanFile 为空：' + $script:PlanFileValue
        }
        $parsed = $null
        try {
            $parsed = ConvertTo-Hashtable (ConvertFrom-Json $rawPlan)
        }
        catch {
            $parsed = $null
        }
        if ($parsed -and $parsed.beats) {
            $beats = @($parsed.beats | ForEach-Object { [string]$_ } | Where-Object { $_.Trim() })
            if ($beats.Count -lt $SceneCount) {
                throw 'PlanFile 的节拍不足：需要 ' + $SceneCount + ' 个，实际 ' + $beats.Count + ' 个'
            }
            return [ordered]@{
                title = [string]$parsed.title
                beats = @($beats | Select-Object -First $SceneCount)
                cast = [string]$parsed.cast
                locations = [string]$parsed.locations
                props = [string]$parsed.props
                hook = [string]$parsed.hook
                state = [string]$parsed.state
            }
        }
        throw 'PlanFile 格式不正确：需要包含 title 和 beats 数组'
    }

    $bible = Get-BibleText $script:Archive $StateBefore
    $styleLine = if ($script:StyleValue) { 'Style: ' + $script:StyleValue + '.' } else { '' }
    $beatTemplate = (1..$SceneCount | ForEach-Object { $_.ToString() + '. <one concrete beat that changes the situation>' }) -join "`n"
    $prompt = @"
Plan episode $EpisodeId for a continuing short-drama series. Continue from the series bible; never restart the story.
$styleLine
Premise: $script:PremiseValue
Series bible:
$bible
Output exactly:
TITLE: <3-5 English words>
$beatTemplate
CAST: <characters who must appear, comma separated>
LOCATIONS: <places, comma separated>
PROPS: <objects that must stay consistent, comma separated>
HOOK: <unresolved question at the end>
STATE: <concrete ending situation the next episode continues from>
"@
    $raw = Invoke-ModelText -Role 'story' -Prompt $prompt -NumPredict 500 -Attempts 2
    $title = ''
    if ($raw -match '(?m)^\s*TITLE\s*:\s*(.+)$') { $title = $Matches[1].Trim().Trim('"', "'") }
    $beats = @(
        [regex]::Matches($raw, '(?m)^\s*\d+[\.\)、]\s*(.+)$') |
            ForEach-Object { $_.Groups[1].Value.Trim() } |
            Where-Object { $_ }
    )
    if ($beats.Count -lt $SceneCount) {
        throw '规划失败：模型只返回 ' + $beats.Count + ' 个节拍，需要 ' + $SceneCount + ' 个'
    }
    $field = {
        param([string]$Name)
        if ($raw -match ('(?m)^\s*' + [regex]::Escape($Name) + '\s*:\s*(.+)$')) {
            return $Matches[1].Trim()
        }
        return ''
    }
    return [ordered]@{
        title = $title
        beats = @($beats | Select-Object -First $SceneCount)
        cast = (& $field 'CAST')
        locations = (& $field 'LOCATIONS')
        props = (& $field 'PROPS')
        hook = (& $field 'HOOK')
        state = (& $field 'STATE')
    }
}

function Update-ArchiveAfterEpisode {
    param(
        [string]$EpisodeId,
        [string]$Title,
        [string]$Summary,
        [string]$StateBefore,
        [string]$StateAfter,
        [string]$Hook,
        [int]$SceneCount,
        [int]$ShotSecondsValue,
        [string[]]$AssetIds
    )
    $episodes = @(@($script:Archive.episodes) | Where-Object { $_ -and $_.id -and $_.id -ne $EpisodeId })
    $episodes += [ordered]@{
        id = $EpisodeId
        title = $Title
        summary = $Summary
        stateBefore = $StateBefore
        stateAfter = $StateAfter
        hook = $Hook
        scenes = $SceneCount
        duration = $SceneCount * $ShotSecondsValue
    }
    $script:Archive.episodes = @($episodes | Sort-Object { Get-EpisodeNumber $_.id })

    $hooks = @()
    foreach ($episode in @($script:Archive.episodes)) {
        if ($episode.hook -and ($hooks -notcontains $episode.hook)) {
            $hooks += [string]$episode.hook
        }
    }
    if ($hooks.Count -gt 5) {
        $hooks = @($hooks[($hooks.Count - 5)..($hooks.Count - 1)])
    }
    $script:Archive.hooks = @($hooks)
    $script:Archive.state = Get-LatestState $script:Archive

    foreach ($asset in @($script:Archive.assets)) {
        if ($asset -and $AssetIds -contains $asset.id) {
            if (-not $asset.firstEp) { $asset.firstEp = $EpisodeId }
            $asset.lastEp = $EpisodeId
        }
    }
    $script:Archive.updatedAt = (Get-Date).ToString('o')
}

function Write-Archive {
    $jsonPath = Join-Path $script:SeriesDir '系列档案.json'
    $mdPath = Join-Path $script:SeriesDir '系列档案.md'
    $json = $script:Archive | ConvertTo-Json -Depth 20
    Write-TextAtomic $jsonPath ($json + "`n")

    $lines = @()
    $lines += '# 系列档案：' + [string]$script:Archive.title
    $lines += ''
    $lines += '- 梗概：' + [string]$script:Archive.premise
    $lines += '- 风格：' + [string]$script:Archive.style
    $lines += '- 每集时长：' + [string]$script:Archive.epSeconds + ' 秒'
    $lines += '- 单镜时长：' + [string]$script:Archive.shotSeconds + ' 秒'
    $lines += '- 当前状态：' + [string]$script:Archive.state
    $lines += '- 未回收钩子：' + ((@($script:Archive.hooks) -join '；') -replace '^$', '无')
    $lines += ''
    $lines += '## 资产'
    $assets = @(@($script:Archive.assets) | Where-Object { $_ -and $_.id })
    if ($assets.Count -eq 0) {
        $lines += '- 暂无'
    }
    else {
        foreach ($asset in $assets) {
            $lines += '- `' + $asset.id + '`（' + $asset.kind + '，' + [string]$asset.cn + '）：' + [string]$asset.facts
        }
    }
    $lines += ''
    $lines += '## 剧集'
    $episodes = @(@($script:Archive.episodes) | Sort-Object { Get-EpisodeNumber $_.id })
    if ($episodes.Count -eq 0) {
        $lines += '- 暂无'
    }
    else {
        foreach ($episode in $episodes) {
            $lines += '- ' + $episode.id + ' ' + [string]$episode.title + '：' + [string]$episode.summary
            $lines += '  - 结尾状态：' + [string]$episode.stateAfter
            $lines += '  - 钩子：' + [string]$episode.hook
        }
    }
    Write-TextAtomic $mdPath (($lines -join "`n") + "`n")
}

function Remove-StagingSafe {
    param([string]$Path)
    $resolved = [System.IO.Path]::GetFullPath($Path)
    $root = [System.IO.Path]::GetFullPath($script:SeriesDir)
    if ($resolved.StartsWith($root + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Publish-Episode {
    param([string]$StageDir, [string]$EpisodeId, $Manifest)
    $epDir = Join-Path $script:SeriesDir $EpisodeId
    $backupRoot = Join-Path $script:SeriesDir '.backup'
    [void][System.IO.Directory]::CreateDirectory($backupRoot)
    $backupDir = ''
    if (Test-Path -LiteralPath $epDir) {
        $backupDir = Join-Path $backupRoot ($EpisodeId + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
        Move-Item -LiteralPath $epDir -Destination $backupDir -Force
    }
    try {
        Move-Item -LiteralPath $StageDir -Destination $epDir -Force
        $reportPath = Join-Path $epDir '校验报告.md'
        if (Test-Path -LiteralPath $reportPath) {
            $reportText = Get-Text $reportPath
            if ($reportText.Contains($StageDir)) {
                Write-Utf8 $reportPath ($reportText.Replace($StageDir, $epDir))
            }
        }
        Write-Utf8 (Join-Path $epDir 'manifest.json') (($Manifest | ConvertTo-Json -Depth 10) + "`n")
        Write-Utf8 (Join-Path $epDir '.done') ((Get-Date).ToString('o') + "`n")
    }
    catch {
        if ((Test-Path -LiteralPath $epDir) -and $backupDir) {
            Remove-Item -LiteralPath $epDir -Recurse -Force -ErrorAction SilentlyContinue
            Move-Item -LiteralPath $backupDir -Destination $epDir -Force
        }
        Remove-StagingSafe $StageDir
        throw
    }
}

function Invoke-Episode {
    param(
        [string]$EpisodeId,
        [int]$EpSecondsValue,
        [int]$ShotSecondsValue,
        [int]$SceneCountValue
    )
    $stateBefore = Get-StateBefore $script:Archive $EpisodeId
    $plan = Get-Plan -EpisodeId $EpisodeId -StateBefore $stateBefore -SceneCount $SceneCountValue
    if (-not $plan.title) {
        $plan.title = 'Episode ' + (Get-EpisodeNumber $EpisodeId)
    }

    [Console]::WriteLine('===== ' + $EpisodeId)
    [Console]::WriteLine('[ep] 生成 ' + $EpisodeId + '：' + $plan.title)
    [Console]::WriteLine('[ep] 前情：' + $stateBefore)

    $locations = @(Get-PlanLocations $plan.locations)
    $scenes = @()
    for ($sceneIndex = 1; $sceneIndex -le $SceneCountValue; $sceneIndex++) {
        $location = if ($locations.Count -gt 0) { $locations[($sceneIndex - 1) % $locations.Count] } else { 'STREET' }
        $location = Get-SceneToken $location 'STREET'
        $timeOfDay = Get-TimeToken $sceneIndex
        $previousTail = ''
        if ($scenes.Count -gt 0) {
            $previousTail = @($scenes[-1] -split "`r?`n" | Select-Object -Last 3) -join "`n"
        }
        $bible = Get-BibleText $script:Archive $stateBefore
        $styleLine = if ($script:StyleValue) { 'Style: ' + $script:StyleValue + '.' } else { '' }
        $prompt = @"
Write scene $sceneIndex of $SceneCountValue for episode $EpisodeId of a continuing short-drama series. Work in English.
$styleLine
Premise: $script:PremiseValue
Series bible:
$bible
Beat to show: $($plan.beats[$sceneIndex - 1])
Suggested location: $location
Suggested time: $timeOfDay
Previous scene tail:
$previousTail
Start with exactly one scene heading in the form:
## $EpisodeId-SC$($sceneIndex.ToString('000')) INT · $location · $timeOfDay
Then write 3-6 lines. Wrap every action line in [ ]. Dialogue is "SPEAKER (optional hint): line" under 15 words and must use a concrete named character, never NAME or CONCRETE_NAME. Respect the beat, never restart the story, and end on a changed situation.
"@
        try {
            $rawScene = Invoke-ModelText -Role 'story' -Prompt $prompt -NumPredict 650 -Attempts 3
        }
        catch {
            throw ('第 ' + $sceneIndex + ' 场生成失败：' + $_.Exception.Message)
        }
        $scene = Normalize-Scene -Raw $rawScene -EpisodeId $EpisodeId -SceneNumber $sceneIndex -Location $location -TimeOfDay $timeOfDay
        $scenes += $scene
        [Console]::WriteLine('[scene] ' + $EpisodeId + '-SC' + $sceneIndex.ToString('000') + ' 完成')
    }

    $scriptText = '# ' + $EpisodeId + ' ' + $plan.title + "`n> 前情：" + $stateBefore + "`n`n" + ($scenes -join "`n`n") + "`n"

    $entries = @(Get-AssetEntries -ScriptText $scriptText -Plan $plan -EpisodeId $EpisodeId)
    foreach ($entry in $entries) {
        [void](New-Asset -Archive $script:Archive -Kind $entry.kind -Cn $entry.cn -En $entry.en -Facts $entry.facts)
    }
    foreach ($cast in @(Get-PlanLocations $plan.cast)) {
        [void](New-Asset -Archive $script:Archive -Kind 'CHAR' -Cn $cast -En $cast -Facts 'Permanent identity anchor, consistent face, build, hair and one outfit; keep the same person across every shot.')
    }
    foreach ($location in @(Get-PlanLocations $plan.locations)) {
        [void](New-Asset -Archive $script:Archive -Kind 'LOC' -Cn $location -En $location -Facts 'Empty location plate with fixed spatial anchors, consistent architecture, materials and relative positions.')
    }
    $planProps = @(Get-PlanLocations $plan.props)
    foreach ($prop in $planProps) {
        [void](New-Asset -Archive $script:Archive -Kind 'PROP' -Cn $prop -En $prop -Facts 'Consistent shape, material, condition and scale; keep the same prop across shots.')
    }

    $imageLines = @()
    $imageLines += '# ' + $EpisodeId + ' 图片提示词'
    $imageLines += ''
    $imageLines += '## 资产设定（系列锁定）'
    $imageLines += ''
    $assetIds = @()
    foreach ($asset in @($script:Archive.assets)) {
        if (-not $asset -or -not $asset.id) { continue }
        $assetIds += $asset.id
        $body = Get-AssetBody -Asset $asset -StyleValue $script:StyleValue
        $imageLines += '### ' + $asset.id + ' · ' + [string]$asset.en
        $imageLines += $body
        $imageLines += ''
    }

    $imageLines += '## 分镜与冻结关键帧'
    $imageLines += ''
    $keyframes = @{}
    for ($sceneIndex = 1; $sceneIndex -le $scenes.Count; $sceneIndex++) {
        $scene = $scenes[$sceneIndex - 1]
        $shotId = 'SHOT-' + $EpisodeId + '-SC' + $sceneIndex.ToString('000')
        $sceneAssets = @(Get-SceneAssets -SceneText $scene -Archive $script:Archive)
        $frame = Get-Keyframe -SceneText $scene -ShotId $shotId -StyleValue $script:StyleValue -SceneAssets $sceneAssets
        $keyframes[$shotId] = $frame
        $imageLines += '### ' + $shotId
        $imageLines += $frame
        $imageLines += ''
    }

    $videoLines = @()
    $videoLines += '# ' + $EpisodeId + ' 视频提示词'
    $videoLines += ''
    for ($sceneIndex = 1; $sceneIndex -le $scenes.Count; $sceneIndex++) {
        $scene = $scenes[$sceneIndex - 1]
        $shotId = 'SHOT-' + $EpisodeId + '-SC' + $sceneIndex.ToString('000')
        $motionId = 'MOTION-' + $EpisodeId + '-SC' + $sceneIndex.ToString('000')
        $video = Get-VideoPrompt -SceneText $scene -Keyframe $keyframes[$shotId] -ShotId $shotId -StyleValue $script:StyleValue
        $videoLines += '## ' + $motionId
        $videoLines += '- 时长：' + $ShotSecondsValue + 's'
        $videoLines += '- 视觉依据：' + $shotId
        $videoLines += '- 输入参考图：无（文生视频）'
        $videoLines += 'integrated_multimodal_description: ' + $video.Description
        $videoLines += 'overall_soundscape: ' + $video.Soundscape
        $videoLines += ''
    }

    $wrap = Get-Wrap -ScriptText $scriptText -Plan $plan -StateBefore $stateBefore -EpisodeId $EpisodeId
    $stage = Join-Path (Join-Path $script:SeriesDir '.staging') ($EpisodeId + '-' + [Guid]::NewGuid().ToString('N'))
    [void][System.IO.Directory]::CreateDirectory($stage)
    Write-Utf8 (Join-Path $stage '剧本.md') $scriptText
    Write-Utf8 (Join-Path $stage '图片提示词.md') (($imageLines -join "`n") + "`n")
    Write-Utf8 (Join-Path $stage '视频提示词.md') (($videoLines -join "`n") + "`n")

    [Console]::WriteLine('[validate] 校验 ' + $EpisodeId)
    try {
        Invoke-Validator -StageDir $stage -EpSecondsValue $EpSecondsValue -ShotSecondsValue $ShotSecondsValue -SceneCountValue $SceneCountValue | Out-Null
    }
    catch {
        Remove-StagingSafe $stage
        throw ('校验未通过，未发布 ' + $EpisodeId + '：' + $_.Exception.Message)
    }

    $manifest = [ordered]@{
        id = $EpisodeId
        title = $plan.title
        duration = $SceneCountValue * $ShotSecondsValue
        scenes = $SceneCountValue
        shotSeconds = $ShotSecondsValue
        generatedAt = (Get-Date).ToString('o')
        modelConfig = if ($script:ModelConfigFile) { [System.IO.Path]::GetFileName($script:ModelConfigFile) } else { '' }
        validation = 'passed'
    }
    Publish-Episode -StageDir $stage -EpisodeId $EpisodeId -Manifest $manifest

    Update-ArchiveAfterEpisode -EpisodeId $EpisodeId -Title $plan.title -Summary $wrap.Summary -StateBefore $stateBefore -StateAfter $wrap.State -Hook $wrap.Hook -SceneCount $SceneCountValue -ShotSecondsValue $ShotSecondsValue -AssetIds $assetIds
    Write-Archive
    [Console]::WriteLine('[done] ' + $EpisodeId + ' 完成')
}

try {
    [void][System.IO.Directory]::CreateDirectory($script:TempRoot)
    $nodeCommand = Get-Command node -ErrorAction Stop
    $script:NodeExe = $nodeCommand.Source

    if (-not $Premise.Trim()) {
        throw 'Premise 不能为空'
    }
    if ($Premise -match '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]') {
        throw 'Premise 包含控制字符'
    }
    if (-not (Test-Path -LiteralPath $script:ModelCli)) {
        throw '缺少模型入口：' + $script:ModelCli
    }
    if (-not (Test-Path -LiteralPath $script:Validator)) {
        throw '缺少校验器：' + $script:Validator
    }
    if ($Count -lt 1 -or $Count -gt 100) {
        throw 'Count 必须在 1~100 之间'
    }
    if ($EpSeconds -lt 12 -or $EpSeconds -gt 60) {
        throw 'EpSeconds 必须在 12~60 之间'
    }
    if ($ShotSeconds -lt 3 -or $ShotSeconds -gt 10) {
        throw 'ShotSeconds 必须在 3~10 之间'
    }
    $sceneCount = [int][Math]::Round($EpSeconds / $ShotSeconds)
    $sceneCount = [Math]::Max(2, [Math]::Min(6, $sceneCount))
    $actualSeconds = $sceneCount * $ShotSeconds
    $tolerance = [Math]::Max(3, [int][Math]::Round($EpSeconds * 0.15))
    if ([Math]::Abs($actualSeconds - $EpSeconds) -gt $tolerance) {
        throw ('时长不匹配：每集 ' + $EpSeconds + ' 秒、单镜 ' + $ShotSeconds + ' 秒，按 2~6 场会得到 ' + $actualSeconds + ' 秒；请调整时长')
    }
    if ($PlanFile -and $Count -ne 1) {
        throw 'PlanFile 只允许 Count=1'
    }

    if ($env:SHORTDRAMA_DEBUG) {
        [Console]::Error.WriteLine('[debug] SeriesDir=[' + [string]$SeriesDir + ']')
    }
    if ([string]::IsNullOrWhiteSpace($SeriesDir)) {
        throw 'SeriesDir 不能为空'
    }
    $script:SeriesDir = [System.IO.Path]::GetFullPath($SeriesDir).TrimEnd('\', '/')
    if (-not $script:SeriesDir) {
        throw 'SeriesDir 不能为空'
    }
    $seriesRoot = [System.IO.Path]::GetFullPath((Join-Path $script:ScriptRoot '剧集')).TrimEnd('\', '/')
    if ($script:SeriesDir.Equals($seriesRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw 'SeriesDir 不能是剧集根目录，请为每个系列指定独立子目录'
    }
    [void][System.IO.Directory]::CreateDirectory($script:SeriesDir)
    $script:SeriesName = Split-Path -Leaf $script:SeriesDir
    if (-not $script:SeriesName) {
        throw '无法从 SeriesDir 读取系列名'
    }

    if ($ModelConfigFile) {
        $script:ModelConfigFile = [System.IO.Path]::GetFullPath($ModelConfigFile)
        if (-not (Test-Path -LiteralPath $script:ModelConfigFile)) {
            throw '模型快照不存在：' + $script:ModelConfigFile
        }
    }
    if ($PlanFile) {
        $script:PlanFileValue = [System.IO.Path]::GetFullPath($PlanFile)
        if (-not (Test-Path -LiteralPath $script:PlanFileValue)) {
            throw 'PlanFile 不存在：' + $script:PlanFileValue
        }
    }

    $archivePath = Join-Path $script:SeriesDir '系列档案.json'
    if (Test-Path -LiteralPath $archivePath) {
        $archiveText = Get-Text $archivePath
        if (-not $archiveText.Trim()) {
            throw '系列档案为空：' + $archivePath
        }
        try {
            $script:Archive = ConvertTo-Hashtable (ConvertFrom-Json $archiveText)
        }
        catch {
            throw '系列档案 JSON 解析失败：' + $_.Exception.Message
        }
    }

    $epValue = $EpSeconds
    $shotValue = $ShotSeconds
    $styleValue = $Style.Trim()
    if ($script:Archive) {
        if (-not $PSBoundParameters.ContainsKey('EpSeconds') -and $script:Archive.epSeconds) {
            $epValue = [int]$script:Archive.epSeconds
        }
        if (-not $PSBoundParameters.ContainsKey('ShotSeconds') -and $script:Archive.shotSeconds) {
            $shotValue = [int]$script:Archive.shotSeconds
        }
        if (-not $PSBoundParameters.ContainsKey('Style') -and $script:Archive.style) {
            $styleValue = [string]$script:Archive.style
        }
    }
    if (-not $script:Archive) {
        $script:Archive = [ordered]@{
            version = 1
            title = $script:SeriesName
            premise = $Premise.Trim()
            style = $styleValue
            epSeconds = $epValue
            shotSeconds = $shotValue
            initialState = 'Series start.'
            state = 'Series start.'
            hooks = @()
            assets = @()
            episodes = @()
            updatedAt = (Get-Date).ToString('o')
        }
    }
    else {
        if (-not $script:Archive.title) { $script:Archive.title = $script:SeriesName }
        if (-not $script:Archive.premise) { $script:Archive.premise = $Premise.Trim() }
        if (-not $script:Archive.initialState) { $script:Archive.initialState = 'Series start.' }
        if (-not $script:Archive.state) { $script:Archive.state = $script:Archive.initialState }
        if (-not $script:Archive.hooks) { $script:Archive.hooks = @() }
        if (-not $script:Archive.assets) { $script:Archive.assets = @() }
        if (-not $script:Archive.episodes) { $script:Archive.episodes = @() }
        if ($Premise.Trim() -and $script:Archive.premise -ne $Premise.Trim()) {
            [Console]::Error.WriteLine('[warn] 系列梗概已更新，后续集将使用新梗概')
            $script:Archive.premise = $Premise.Trim()
        }
    }
    $script:Archive.style = $styleValue
    $script:Archive.epSeconds = $epValue
    $script:Archive.shotSeconds = $shotValue
    $script:PremiseValue = [string]$script:Archive.premise
    $script:StyleValue = $styleValue

    $sceneCount = [int][Math]::Round($epValue / $shotValue)
    $sceneCount = [Math]::Max(2, [Math]::Min(6, $sceneCount))
    $actualSeconds = $sceneCount * $shotValue
    $tolerance = [Math]::Max(3, [int][Math]::Round($epValue * 0.15))
    if ([Math]::Abs($actualSeconds - $epValue) -gt $tolerance) {
        throw ('时长不匹配：每集 ' + $epValue + ' 秒、单镜 ' + $shotValue + ' 秒，按 2~6 场会得到 ' + $actualSeconds + ' 秒；请调整时长')
    }

    $startNumber = 0
    if ($StartEP) {
        if ($StartEP -notmatch '^(?:EP)?(\d{1,4})$') {
            throw 'StartEP 必须是 EP001 或 1 这样的编号'
        }
        $startNumber = [int]$Matches[1]
        if ($startNumber -lt 1 -or $startNumber -gt 9999) {
            throw 'StartEP 超出范围'
        }
    }
    else {
        $startNumber = Get-NextEpisodeNumber -Directory $script:SeriesDir -Archive $script:Archive
    }

    for ($index = 0; $index -lt $Count; $index++) {
        $episodeId = Get-EpisodeId ($startNumber + $index)
        Invoke-Episode -EpisodeId $episodeId -EpSecondsValue $epValue -ShotSecondsValue $shotValue -SceneCountValue $sceneCount
    }
    exit 0
}
catch {
    $message = $_.Exception.Message
    [Console]::Error.WriteLine('[fatal] ' + $message)
    if ($script:SeriesDir) {
        $stagingRoot = Join-Path $script:SeriesDir '.staging'
        if (Test-Path -LiteralPath $stagingRoot) {
            Get-ChildItem -LiteralPath $stagingRoot -Directory -ErrorAction SilentlyContinue |
                ForEach-Object { Remove-StagingSafe $_.FullName }
            $remaining = @(Get-ChildItem -LiteralPath $stagingRoot -Force -ErrorAction SilentlyContinue)
            if ($remaining.Count -eq 0) {
                Remove-Item -LiteralPath $stagingRoot -Force -ErrorAction SilentlyContinue
            }
        }
    }
    if ($env:SHORTDRAMA_DEBUG) {
        [Console]::Error.WriteLine([string]$_.ScriptStackTrace)
    }
    exit 1
}
finally {
    Remove-Item -LiteralPath $script:TempRoot -Recurse -Force -ErrorAction SilentlyContinue
}

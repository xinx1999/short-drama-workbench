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
$script:ModelProfileValue = ''
$script:ModelModels = [ordered]@{ story = ''; image = ''; video = '' }
$script:PipelineLockPath = ''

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

function Get-PersonKey {
    param([string]$Text)
    $value = ([string]$Text).Trim().ToLowerInvariant()
    $value = $value -replace '[^a-z0-9\u4e00-\u9fff]', ''
    return $value
}

function Get-EditDistance {
    param([string]$Left, [string]$Right)
    $a = ([string]$Left).ToLowerInvariant()
    $b = ([string]$Right).ToLowerInvariant()
    if (-not $a) { return $b.Length }
    if (-not $b) { return $a.Length }
    $previous = New-Object int[] ($b.Length + 1)
    for ($j = 0; $j -le $b.Length; $j++) { $previous[$j] = $j }
    for ($i = 1; $i -le $a.Length; $i++) {
        $current = New-Object int[] ($b.Length + 1)
        $current[0] = $i
        for ($j = 1; $j -le $b.Length; $j++) {
            $cost = if ($a[$i - 1] -eq $b[$j - 1]) { 0 } else { 1 }
            $current[$j] = [Math]::Min(
                [Math]::Min($previous[$j] + 1, $current[$j - 1] + 1),
                $previous[$j - 1] + $cost
            )
        }
        $previous = $current
    }
    return $previous[$b.Length]
}

function Get-CharacterBible {
    param($Archive)
    $characters = @(@($Archive.characters) | Where-Object { $_ -and $_.name })
    if ($characters.Count -eq 0) {
        return 'Canonical characters: none registered yet.'
    }
    $parts = @('Canonical characters (locked; reuse these exact names, genders and outfits):')
    foreach ($character in $characters) {
        $bits = @([string]$character.name)
        $aliases = @($character.aliases | Where-Object { $_ })
        if ($aliases.Count -gt 0) { $bits += 'aliases=' + ($aliases -join '/') }
        if ($character.gender) { $bits += 'gender=' + [string]$character.gender }
        if ($character.age) { $bits += 'age=' + [string]$character.age }
        if ($character.build) { $bits += 'build=' + [string]$character.build }
        if ($character.hair) { $bits += 'hair=' + [string]$character.hair }
        if ($character.wardrobe) { $bits += 'wardrobe=' + [string]$character.wardrobe }
        if ($character.voice) { $bits += 'voice=' + [string]$character.voice }
        if ($character.assetId) { $bits += 'asset=' + [string]$character.assetId }
        $parts += '- ' + ($bits -join '; ')
    }
    return ($parts -join "`n")
}

function Get-CharacterSpeakerIdMap {
    param($Archive)
    $map = @{}
    $index = 1
    foreach ($character in @($Archive.characters)) {
        if (-not $character -or -not $character.name) { continue }
        $key = Get-PersonKey $character.name
        if (-not $key -or $map.ContainsKey($key)) { continue }
        $map[$key] = 'S' + $index
        $index++
    }
    return $map
}

function Find-Character {
    param($Archive, [string]$Name)
    $key = Get-PersonKey $Name
    if (-not $key) { return $null }
    foreach ($character in @($Archive.characters)) {
        if (-not $character) { continue }
        $names = @($character.name, $character.id, $character.role) + @($character.aliases)
        foreach ($candidate in $names) {
            if ($candidate -and (Get-PersonKey $candidate) -eq $key) {
                return $character
            }
        }
    }
    if ($key.Length -ge 4 -and $key -notmatch '\d$') {
        foreach ($character in @($Archive.characters)) {
            if (-not $character) { continue }
            $names = @($character.name) + @($character.aliases)
            foreach ($candidate in $names) {
                $candidateKey = Get-PersonKey $candidate
                if ($candidateKey.Length -lt 4 -or $candidateKey -match '\d$') { continue }
                if ($key.Contains($candidateKey) -or $candidateKey.Contains($key)) {
                    return $character
                }
            }
        }
    }
    $fuzzy = @()
    foreach ($character in @($Archive.characters)) {
        if (-not $character) { continue }
        $names = @($character.name) + @($character.aliases)
        foreach ($candidate in $names) {
            $candidateKey = Get-PersonKey $candidate
            if ($candidateKey.Length -lt 4 -or $candidateKey -match '\d$') { continue }
            $limit = if ($key.Length -ge 8 -and $candidateKey.Length -ge 8) { 2 } else { 1 }
            $distance = Get-EditDistance $key $candidateKey
            if ($distance -le $limit) {
                $fuzzy += [pscustomobject]@{ character = $character; distance = $distance }
            }
        }
    }
    if ($fuzzy.Count -gt 0) {
        $bestDistance = ($fuzzy | Measure-Object -Property distance -Minimum).Minimum
        $best = @($fuzzy | Where-Object { $_.distance -eq $bestDistance } | ForEach-Object { $_.character } | Select-Object -Unique)
        if ($best.Count -eq 1) {
            return $best[0]
        }
    }
    return $null
}

function New-Character {
    param(
        $Archive,
        [string]$Name,
        [string]$Role = '',
        [string]$Gender = '',
        [string]$Age = '',
        [string]$Build = '',
        [string]$Hair = '',
        [string]$Wardrobe = '',
        [string]$Voice = '',
        [string]$Notes = ''
    )
    $cleanName = ([string]$Name).Trim()
    $cleanName = $cleanName -replace '\s*\([^)]*\)\s*$', ''
    $cleanName = $cleanName -replace '(?i)\s*[-–—]\s*(?:alias|voice only|off-screen|offscreen)\s*$', ''
    if (-not $cleanName) { return $null }
    $existing = Find-Character $Archive $cleanName
    if ($existing) {
        $aliases = @($existing.aliases | Where-Object { $_ })
        if ((Get-PersonKey $cleanName) -ne (Get-PersonKey $existing.name) -and $aliases -notcontains $cleanName) {
            $existing.aliases = @($aliases + $cleanName)
        }
        if ($Role -and -not $existing.role) { $existing.role = $Role }
        if ($Gender -and -not $existing.gender) { $existing.gender = $Gender }
        if ($Age -and -not $existing.age) { $existing.age = $Age }
        if ($Build -and -not $existing.build) { $existing.build = $Build }
        if ($Hair -and -not $existing.hair) { $existing.hair = $Hair }
        if ($Wardrobe -and -not $existing.wardrobe) { $existing.wardrobe = $Wardrobe }
        if ($Voice -and -not $existing.voice) { $existing.voice = $Voice }
        if ($Notes -and -not $existing.notes) { $existing.notes = $Notes }
        return $existing
    }
    $used = @{}
    foreach ($character in @($Archive.characters)) {
        if ($character -and $character.id) { $used[$character.id] = $true }
    }
    $base = 'CHAR-' + (Get-Slug $cleanName)
    $id = $base
    $suffix = 2
    while ($used.ContainsKey($id)) {
        $id = $base + '-' + $suffix
        $suffix++
    }
    $character = [ordered]@{
        id = $id
        name = $cleanName
        aliases = @()
        role = $Role
        gender = $Gender
        age = $Age
        build = $Build
        hair = $Hair
        wardrobe = $Wardrobe
        voice = $Voice
        assetId = ''
        firstEp = ''
        lastEp = ''
        notes = $Notes
    }
    $Archive.characters = @($Archive.characters) + $character
    return $character
}

function Get-SceneSpeakerNames {
    param([string]$SceneText)
    return @(Get-SceneSpeakers $SceneText)
}

function Normalize-SceneSpeakers {
    param([string]$SceneText, $Archive)
    $out = @()
    foreach ($line in @($SceneText -split "`r?`n")) {
        $line = $line -replace '\*\*|__', ''
        if ($line -match '^([A-Z][A-Za-z0-9 _-]{1,30})\s*(\([^)]*\))?\s*:\s*(.+)$') {
            $raw = $Matches[1].Trim()
            $hint = [string]$Matches[2]
            $value = [string]$Matches[3]
            if ($hint -match '(?i)^\(\s*(?:no\s*hint|none|n/?a|optional|neutral|no\s*delivery)\s*\)$') {
                $hint = ''
            }
            $character = Find-Character $Archive $raw
            if ($character) {
                $line = [string]$character.name + $(if ($hint) { ' ' + $hint } else { '' }) + ': ' + $value
            }
        }
        $out += $line
    }
    return ($out -join "`n")
}

function Get-DialogueWordCount {
    param([string]$Text)
    $total = 0
    foreach ($line in @($Text -split "`r?`n")) {
        if ($line -match '^[A-Z][A-Za-z0-9 _-]{1,30}\s*(?:\([^)]*\))?\s*:\s*(.+)$') {
            $value = [string]$Matches[1]
            $ascii = [regex]::Matches($value, "[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*").Count
            $cjk = [regex]::Matches($value, '[\u4e00-\u9fff]').Count
            $total += $ascii + $cjk
        }
    }
    return $total
}

function Get-DialogueKey {
    param([string]$Text)
    $value = ([string]$Text).ToLowerInvariant()
    $value = $value -replace '[^a-z0-9\u4e00-\u9fff]+', ' '
    return ($value -replace '\s+', ' ').Trim()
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
        [int]$SceneCountValue,
        [string]$ArchiveFile = ''
    )
    if (-not (Test-Path -LiteralPath $script:Validator)) {
        throw '缺少校验器：' + $script:Validator
    }
    $arguments = (Quote-Argument $script:Validator) + ' ' +
        (Quote-Argument $script:SeriesDir) + ' ' +
        (Quote-Argument $StageDir) + ' ' +
        $EpSecondsValue + ' ' + $ShotSecondsValue + ' ' + $SceneCountValue
    if ($ArchiveFile) {
        $arguments += ' ' + (Quote-Argument $ArchiveFile)
    }
    $result = Invoke-ProcessCapture -FileName $script:NodeExe -Arguments $arguments -TimeoutMs 60000
    if ($result.ExitCode -ne 0) {
        $stdoutLines = @(
            ([string]$result.StdOut) -split "`r?`n" |
                Where-Object { $_.Trim() } |
                Select-Object -Last 8
        )
        $stderrLines = @(
            ([string]$result.StdErr) -split "`r?`n" |
                Where-Object { $_.Trim() } |
                Select-Object -Last 8
        )
        $detail = @($stdoutLines + $stderrLines) -join ' | '
        if (-not $detail) {
            $detail = '校验器没有输出'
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
    $characterBible = Get-CharacterBible $Archive
    if ($characterBible) {
        $parts += $characterBible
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

function Test-RoleLabelName {
    param([string]$Name)
    $value = ([string]$Name).Trim()
    if (-not $value) { return $true }
    $value = $value -replace '(?i)^(?:THE|A|AN)\s+', ''
    return $value -match '^(?i:LEAD|CLERK|MANAGER|RIDER|WITNESS|PROTAGONIST|ANTAGONIST|GUARD|DOCTOR|NURSE|OFFICER|POLICE|SECURITY|SECURITY GUARD|STRANGER|CUSTOMER|BOSS|FATHER|MOTHER|SON|DAUGHTER|HUSBAND|WIFE|NARRATOR|VOICE|MAN|WOMAN|BOY|GIRL|OLD MAN|OLD WOMAN|店员|经理|老板|见证人|骑手|主角|反派|保安|医生|护士|警察|陌生人|顾客|旁白|老人|男人|女人|男孩|女孩)$'
}

function Get-ConcreteCastNames {
    param([string]$Text, $Archive = $null)
    if (-not $Archive) { $Archive = $script:Archive }
    $names = @()
    foreach ($name in @(Get-PlanLocations $Text)) {
        $clean = ([string]$name).Trim()
        $clean = $clean -replace '\s*\([^)]*\)\s*$', ''
        $clean = $clean -replace '(?i)\s*[-–—]\s*(?:alias|voice only|off-screen|offscreen)\s*$', ''
        if (-not $clean) { continue }
        if ($clean -match '^(?:NONE|N/A|NA|无|暂无)$') { continue }
        if (Test-RoleLabelName $clean) {
            $known = Find-Character $Archive $clean
            if ($known -and $known.name) {
                $names += [string]$known.name
            }
            continue
        }
        $names += $clean
    }
    return @($names | Select-Object -Unique)
}

function Get-CastNamesFromText {
    param([string]$Text)
    $blocked = @(
        'TITLE', 'BEATS', 'SCENE', 'CAST', 'LOCATIONS', 'LOCATION', 'PROPS', 'HOOK', 'STATE',
        'INT', 'EXT', 'NIGHT', 'DAY', 'DUSK', 'DAWN', 'MORNING', 'EVENING', 'AFTERNOON',
        'STORE', 'ROOM', 'ALLEY', 'STREET', 'HOUSE', 'OFFICE', 'CITY', 'BUILDING', 'PARKING',
        'LEAD', 'CLERK', 'MANAGER', 'RIDER', 'WITNESS', 'EMPLOYEE', 'BOSS', 'GUARD', 'DOCTOR',
        'NURSE', 'OFFICER', 'POLICE', 'SECURITY', 'CUSTOMER', 'STRANGER', 'MAN', 'WOMAN', 'BOY', 'GIRL'
    )
    $names = @()
    foreach ($match in [regex]::Matches([string]$Text, '(?m)\b([A-Z][A-Za-z0-9 _-]+(?:\s+[A-Z][A-Za-z0-9 _-]+){1,3})\b')) {
        $candidate = $match.Groups[1].Value.Trim()
        $words = @($candidate -split '\s+' | Where-Object { $_ })
        if ($words.Count -lt 2 -or $words.Count -gt 4) { continue }
        if (@($words | Where-Object { $blocked -contains $_ }).Count -gt 0) { continue }
        if ($candidate -match '^EP\d' -or $candidate -match '\bSC\d+\b') { continue }
        if ($names -notcontains $candidate) { $names += $candidate }
    }
    return @($names | Select-Object -First 4)
}

function Get-SceneToken {
    param([string]$Text, [string]$Fallback)
    $token = ([string]$Text).ToUpperInvariant() -replace '[^A-Z0-9 ]+', ' '
    $token = ($token -replace '\s+', ' ').Trim()
    $blocked = @('NIGHT', 'DAY', 'DUSK', 'DAWN', 'MORNING', 'EVENING', 'AFTERNOON', 'SUNSET', 'SUNRISE', 'INT', 'EXT', 'INTERIOR', 'EXTERIOR', 'LOCATION', 'TIME')
    $tokens = @($token -split '\s+' | Where-Object { $_ })
    if ($tokens.Count -eq 0) {
        return $Fallback
    }
    $blockedCount = @($tokens | Where-Object { $blocked -contains $_ }).Count
    if ($blockedCount -eq $tokens.Count) {
        return $Fallback
    }
    if ($token.Length -gt 48 -or $tokens.Count -gt 6) {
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
        if ($trimmed -match '(?i)^\[?\s*\*?\s*\(?\s*(?:dialogue|word|line)\s*count\b') { continue }
        if ($trimmed -match '(?i)^\[?\s*(?:note|continuity|self-check)\s*:') { continue }
        $body += $trimmed
    }

    $cleanLines = @()
    foreach ($line in $body) {
        $value = $line.Trim()
        $value = $value -replace '\*\*|__', ''
        if (-not $value) { continue }
        if ($value -match '\b(?:LOCATION|TIME|INT/EXT|PLACEHOLDER|CONCRETE_NAME|UPPERCASE|SHORTNAME)\b') {
            continue
        }
        if ($value -match '^\[?\s*["“](.+?)["”]\s*,?\s*([A-Z][A-Za-z0-9 _-]{1,30})\s+(?:says|said|warns|warned|whispers|whispered|shouts|shouted|asks|asked|replies|replied|mutters|muttered|yells|yelled|adds|added)\b') {
            $cleanLines += ($Matches[2].Trim() + ': ' + $Matches[1].Trim())
            continue
        }
        if ($value -match '^\[?\s*([A-Z][A-Za-z0-9 _-]{1,30})\s+(?:says|said|warns|warned|whispers|whispered|shouts|shouted|asks|asked|replies|replied|mutters|muttered|yells|yelled|adds|added)\b[^\]]*["“](.+?)["”]') {
            $cleanLines += ($Matches[1].Trim() + ': ' + $Matches[2].Trim())
            continue
        }
        if ($value -match '^\[\s*([A-Z][A-Za-z0-9 _-]{1,30})\s*(\([^)]*\))?\s*:\s*(.+?)\s*\]$') {
            $speaker = $Matches[1].Trim()
            $hint = [string]$Matches[2]
            $dialogue = [string]$Matches[3]
            if ($hint -match '(?i)^\(\s*(?:no\s*hint|none|n/?a|optional|neutral|no\s*delivery)\s*\)$') {
                $hint = ''
            }
            $dialogue = $dialogue.Trim().Trim('"', '“', '”')
            if ($dialogue) {
                $cleanLines += ($speaker + $(if ($hint) { ' ' + $hint } else { '' }) + ': ' + $dialogue)
                continue
            }
        }
        if ($value -match '^\[.*\]$') {
            $cleanLines += $value
        }
        elseif ($value -match '^[A-Z][A-Za-z0-9 _-]{1,30}\s*(?:\([^)]*\))?\s*:') {
            $cleanLines += $value
        }
        else {
            $cleanLines += ('[' + ($value.Trim('[', ']')) + ']')
        }
    }

    if ($cleanLines.Count -gt 6) {
        $cleanLines = @($cleanLines[0..5])
    }

    $heading = '## ' + $EpisodeId + '-SC' + $SceneNumber.ToString('000') + ' INT · ' + $Location + ' · ' + $TimeOfDay
    return $heading + "`n" + ($cleanLines -join "`n")
}

function Get-SceneBodyLineCount {
    param([string]$SceneText)
    return @(
        $SceneText -split "`r?`n" |
            Where-Object { $_.Trim() -and $_ -notmatch '^##\s+' }
    ).Count
}

function Get-SceneSpeakers {
    param([string]$SceneText)
    $speakers = @()
    foreach ($match in [regex]::Matches($SceneText, '(?m)^([A-Z][A-Za-z0-9 _-]{1,30})\s*(?:\([^)]*\))?\s*:')) {
        $speakers += $match.Groups[1].Value.Trim()
    }
    return @($speakers | Select-Object -Unique)
}

function Get-SceneDialogue {
    param([string]$SceneText)
    $lines = @()
    foreach ($line in @($SceneText -split "`r?`n")) {
        if ($line -match '^([A-Z][A-Za-z0-9 _-]{1,30})\s*(?:\([^)]*\))?\s*:\s*(.+)$') {
            $lines += ($Matches[1] + ': ' + $Matches[2])
        }
    }
    return @($lines)
}

function Find-Asset {
    param($Archive, [string]$Kind, [string]$Cn, [string]$En)
    $wanted = @(
        (Get-PersonKey $Cn),
        (Get-PersonKey $En)
    ) | Where-Object { $_ }
    foreach ($asset in @($Archive.assets)) {
        if (-not $asset -or $asset.kind -ne $Kind) { continue }
        $names = @($asset.cn, $asset.en) + @($asset.aliases)
        foreach ($name in $names) {
            if ($name -and ($wanted -contains (Get-PersonKey $name))) {
                return $asset
            }
        }
    }
    return $null
}

function New-Asset {
    param($Archive, [string]$Kind, [string]$Cn, [string]$En, [string]$Facts)
    $character = $null
    if ($Kind -eq 'CHAR') {
        $character = Find-Character $Archive $En
        if (-not $character) { $character = Find-Character $Archive $Cn }
        if ($character) {
            $En = [string]$character.name
            if (-not $Cn) { $Cn = $En }
            if ($character.assetId) {
                foreach ($asset in @($Archive.assets)) {
                    if ($asset -and $asset.id -eq $character.assetId) {
                        if ($Facts -and -not $asset.facts) { $asset.facts = $Facts }
                        return $asset
                    }
                }
            }
        }
    }
    $existing = Find-Asset $Archive $Kind $Cn $En
    if ($existing) {
        if ($Facts -and -not $existing.facts) { $existing.facts = $Facts }
        if ($En -and -not $existing.en) { $existing.en = $En }
        if ($Cn -and -not $existing.cn) { $existing.cn = $Cn }
        if ($character -and -not $character.assetId) { $character.assetId = [string]$existing.id }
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
    if ($character) {
        $character.assetId = [string]$asset.id
        if (-not $character.firstEp) { $character.firstEp = '' }
    }
    return $asset
}

function Get-AssetEntries {
    param([string]$ScriptText, $Plan, [string]$EpisodeId)
    $knownCharacters = Get-CharacterBible $script:Archive
    $knownAssets = @(
        @($script:Archive.assets) |
            Where-Object { $_ -and $_.id } |
            Select-Object -Last 30 |
            ForEach-Object { '- ' + $_.id + ' (' + $_.kind + ', ' + [string]$_.en + ')' }
    ) -join "`n"
    $prompt = @"
Read this short-drama episode script and extract only the visual assets needed for continuity.
Output 1-8 lines, one asset per line, exactly:
ASSET|CHAR|Chinese name or English name|ENGLISH NAME|permanent visual facts in English
ASSET|LOC|Chinese name or English name|ENGLISH LOCATION|fixed spatial anchors in English
ASSET|PROP|Chinese name or English name|ENGLISH PROP|shape, material, condition and scale in English
Use real names from the script. Never use UPPERCASE_ID, NAME, PLACEHOLDER or other template words. No prose, headings, bullets or code fences.
Reuse an existing character or asset whenever it is the same entity. Do not create a second spelling, a "-2" variant, or a new outfit for an existing character.

$knownCharacters

Known locked assets:
$knownAssets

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
        if ($kind -eq 'CHAR' -and (Test-RoleLabelName $cn)) { continue }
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
        $lead = @($script:Archive.characters | Where-Object { $_ -and $_.name } | Select-Object -First 1)
        if ($lead.Count -eq 0) {
            throw '资产清单为空，且角色表没有可用角色；拒绝生成 LEAD 占位资产。'
        }
        $entries += [ordered]@{
            kind = 'CHAR'
            cn = [string]$lead[0].name
            en = [string]$lead[0].name
            facts = 'Consistent lead character identity, one outfit, stable face and build across every shot.'
        }
    }
    return @($entries)
}

function Sync-CharactersFromCast {
    param($Archive, [string]$CastText)
    $created = @()
    foreach ($name in @(Get-ConcreteCastNames -Text $CastText -Archive $Archive)) {
        $character = New-Character $Archive $name
        if ($character) { $created += $character }
    }
    return @($created)
}

function Parse-CharacterLine {
    param([string]$Line)
    $value = ([string]$Line).Trim()
    if ($value -match '^CHARACTER\s*\|') {
        $value = $value -replace '^CHARACTER\s*\|', ''
    }
    $parts = @($value -split '\|' | ForEach-Object { $_.Trim() })
    if ($parts.Count -lt 4) { return $null }
    $genderIndex = -1
    $genderValue = ''
    for ($index = 0; $index -lt $parts.Count; $index++) {
        if ($parts[$index] -match '(?i)\b(male|masculine|man|female|feminine|woman|nonbinary|non-binary|unknown)\b') {
            $genderIndex = $index
            $genderValue = $Matches[1]
            break
        }
        if ($parts[$index] -match '^(?i:m|f)$') {
            $genderIndex = $index
            $genderValue = $parts[$index]
            break
        }
    }
    if ($genderIndex -lt 1) { return $null }
    $name = $parts[0]
    if (-not $name) { return $null }
    if ($parts.Count -lt 8) {
        $details = (@($parts | Select-Object -Skip ($genderIndex + 1)) -join ', ').Trim()
        $role = ([string]$parts[$genderIndex] -replace '(?i)\b(male|masculine|man|female|feminine|woman|nonbinary|non-binary|unknown|m|f)\b', '' -replace '\([^)]*\)', '').Trim(' ', ',', ';', ':', '-', '–', '—')
        $age = ''
        if ($details -match '(?i)\b(\d{1,2}(?:s)?|twenties|thirties|forties|fifties|sixties|seventies)\b') {
            $age = $Matches[1]
        }
        $build = ''
        if ($details -match '(?i)\b(slim|lean|athletic|average build|medium build|heavy|stocky|muscular|petite)\b') {
            $build = $Matches[1]
        }
        $hair = ''
        if ($details -match '(?i)([^,.;]*\bhair\b[^,.;]*)') {
            $hair = $Matches[1].Trim()
        }
        $wardrobe = ''
        if ($details -match '(?i)([^,.;]*\b(?:uniform|shirt|coat|suit|blouse|dress|jacket|pants|slacks|jeans|boots|shoes|scarf|hat)\b[^,.;]*)') {
            $wardrobe = $Matches[1].Trim()
        }
        $voice = ''
        if ($details -match '(?i)\bvoice\s+([^,.;]+)') {
            $voice = $Matches[1].Trim()
        }
        $gender = $genderValue
        if ($gender -match '^(?i:male|masculine|man|m)$') { $gender = 'male' }
        if ($gender -match '^(?i:female|feminine|woman|f)$') { $gender = 'female' }
        $aliases = @()
        foreach ($part in @($parts | Select-Object -Skip 1)) {
            foreach ($piece in @(([string]$part) -split '[,，;；/]')) {
                $candidate = $piece.Trim()
                if (-not $candidate) { continue }
                if ((Get-PersonKey $candidate) -eq (Get-PersonKey $name)) { continue }
                if ($role -and (Get-PersonKey $candidate) -eq (Get-PersonKey $role)) { continue }
                if (Test-RoleLabelName $candidate -and $aliases -notcontains $candidate) {
                    $aliases += $candidate
                }
            }
        }
        return [pscustomobject]@{
            name = $name
            aliases = @($aliases)
            role = $role
            gender = $gender
            age = $age
            build = $build
            hair = $hair
            wardrobe = $wardrobe
            voice = $voice
        }
    }
    $role = ''
    for ($index = $genderIndex - 1; $index -ge 1; $index--) {
        if ($parts[$index]) {
            $role = $parts[$index]
            break
        }
    }
    $age = if ($genderIndex + 1 -lt $parts.Count) { $parts[$genderIndex + 1] } else { '' }
    $build = if ($genderIndex + 2 -lt $parts.Count) { $parts[$genderIndex + 2] } else { '' }
    $hair = if ($genderIndex + 3 -lt $parts.Count) { $parts[$genderIndex + 3] } else { '' }
    $wardrobe = if ($genderIndex + 4 -lt $parts.Count) { $parts[$genderIndex + 4] } else { '' }
    $voice = if ($genderIndex + 5 -lt $parts.Count) {
        ($parts[($genderIndex + 5)..($parts.Count - 1)] -join ', ')
    }
    else {
        ''
    }
    $gender = $genderValue
    if ($gender -match '^(?i:male|masculine|man|m)$') { $gender = 'male' }
    if ($gender -match '^(?i:female|feminine|woman|f)$') { $gender = 'female' }
    $aliases = @()
    for ($index = 1; $index -lt $genderIndex; $index++) {
        if ($parts[$index] -and $parts[$index] -ne $role -and $parts[$index] -notmatch '^(?i:none|n/a|na|-|无)$') {
            $aliases += $parts[$index]
        }
    }
    if ($role -match '[,，;；/]') {
        $rolePieces = @($role -split '[,，;；/]' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        if ($rolePieces.Count -gt 0) { $role = $rolePieces[-1] }
        foreach ($piece in $rolePieces) { $aliases += $piece }
    }
    $cleanAliases = @()
    foreach ($alias in @($aliases)) {
        foreach ($piece in @(([string]$alias) -split '[,，;；/]')) {
            $candidate = $piece.Trim()
            if (-not $candidate) { continue }
            if ($candidate -match '^(?i:none|n/a|na|-|无)$') { continue }
            if ((Get-PersonKey $candidate) -eq (Get-PersonKey $name)) { continue }
            if ($role -and (Get-PersonKey $candidate) -eq (Get-PersonKey $role)) { continue }
            if ($cleanAliases -notcontains $candidate) { $cleanAliases += $candidate }
        }
    }
    $clothingPattern = '(?i)\b(shirt|jacket|coat|suit|dress|blouse|uniform|hoodie|sweater|trousers|pants|skirt|robe|cloak|armor|boots|shoes|hat|cap|scarf|gloves)\b'
    if ($hair) {
        $hairSegments = @($hair -split '[,;]' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        $hairClothes = @($hairSegments | Where-Object { $_ -match $clothingPattern })
        if ($hairClothes.Count -gt 0) {
            if (-not $wardrobe) {
                $wardrobe = ($hairClothes -join ', ')
            }
            $hair = (@($hairSegments | Where-Object { $_ -notmatch $clothingPattern }) -join ', ')
        }
    }
    if ($build) {
        $buildSegments = @($build -split '[,;]' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        $buildClothes = @($buildSegments | Where-Object { $_ -match $clothingPattern })
        if ($buildClothes.Count -gt 0) {
            if (-not $wardrobe) {
                $wardrobe = ($buildClothes -join ', ')
            }
            $build = (@($buildSegments | Where-Object { $_ -notmatch $clothingPattern }) -join ', ')
        }
    }
    return [pscustomobject]@{
        name = $name
        aliases = @($cleanAliases)
        role = $role
        gender = $gender
        age = $age
        build = $build
        hair = $hair
        wardrobe = $wardrobe
        voice = $voice
    }
}

function Get-CharacterSheet {
    param($Archive, $Plan, [string]$StateBefore, [string]$EpisodeId)
    $cast = @(Get-PlanLocations $Plan.cast)
    if ($cast.Count -eq 0) { return }
    $existing = Get-CharacterBible $Archive
    $prompt = @"
You are the casting and continuity designer for a short-drama episode. Work in English.
Output one line per character, exactly in this pipe format, with no prose, headings or code fences:
CHARACTER|EXACT NAME|aliases comma separated|role|gender|age|build|hair|wardrobe|voice
Episode: $EpisodeId
Premise: $script:PremiseValue
State before this episode: $StateBefore

Existing canonical characters (these fields are locked; do not change them):
$existing

Characters who must appear in this episode:
$($cast -join ', ')

Rules:
- If a cast member is the same person as an existing character, reuse the existing exact name and copy the locked fields unchanged.
- If the cast list uses a role label (LEAD, CLERK, MANAGER, RIDER, WITNESS), invent one concrete personal name for that person and put the role label in aliases. Use that personal name everywhere afterwards.
- Never invent a second spelling, a "-2" variant, a gender flip, or a new default outfit for an existing character.
- One default wardrobe per character. Scene-specific damage, rain or lighting belongs in the shot, not in this locked sheet.
- Keep permanent identity anchors only: age, build, face, hair, permanent marks, one outfit, voice.
"@
    try {
        $raw = Invoke-ModelText -Role 'story' -Prompt $prompt -NumPredict 900 -Attempts 2
        if ($env:SHORTDRAMA_DEBUG) {
            [Console]::Error.WriteLine('[debug] 角色表原始输出：' + (Clip-Text $raw 900))
        }
        $parsedAny = $false
        foreach ($line in @($raw -split "`r?`n")) {
            $item = Parse-CharacterLine $line
            if (-not $item) { continue }
            $character = New-Character -Archive $Archive -Name $item.name `
                -Role $item.role -Gender $item.gender `
                -Age $item.age -Build $item.build `
                -Hair $item.hair -Wardrobe $item.wardrobe `
                -Voice $item.voice
            if (-not $character) { continue }
            foreach ($alias in @($item.aliases)) {
                $aliasText = ([string]$alias).Trim()
                if (-not $aliasText) { continue }
                $aliases = @($character.aliases | Where-Object { $_ })
                if ($aliases -notcontains $aliasText) {
                    $character.aliases = @($aliases + $aliasText)
                }
            }
            $parsedAny = $true
        }
        if (-not $parsedAny) {
            $json = $raw.Trim()
            $json = $json -replace '^```(?:json)?\s*', '' -replace '\s*```$', ''
            $start = $json.IndexOf('[')
            $end = $json.LastIndexOf(']')
            if ($start -ge 0 -and $end -gt $start) {
                $json = $json.Substring($start, $end - $start + 1)
                $items = @(ConvertFrom-Json $json)
                foreach ($item in $items) {
                    if (-not $item -or -not $item.name) { continue }
                    $character = New-Character -Archive $Archive -Name ([string]$item.name) `
                        -Role ([string]$item.role) -Gender ([string]$item.gender) `
                        -Age ([string]$item.age) -Build ([string]$item.build) `
                        -Hair ([string]$item.hair) -Wardrobe ([string]$item.wardrobe) `
                        -Voice ([string]$item.voice)
                    if (-not $character) { continue }
                    foreach ($alias in @($item.aliases)) {
                        $aliasText = ([string]$alias).Trim()
                        if (-not $aliasText) { continue }
                        $aliases = @($character.aliases | Where-Object { $_ })
                        if ($aliases -notcontains $aliasText) {
                            $character.aliases = @($aliases + $aliasText)
                        }
                    }
                }
            }
        }
    }
    catch {
        [Console]::Error.WriteLine('[warn] 角色表模型失败，改用 CAST 名称：' + $_.Exception.Message)
    }
    foreach ($name in $cast) {
        [void](New-Character $Archive ([string]$name))
    }
}

function Get-AssetBody {
    param($Asset, [string]$StyleValue)
    if ($Asset.body) {
        return [string]$Asset.body
    }
    $kindText = switch ($Asset.kind) {
        'CHAR' { 'full-body character identity reference sheet with front, three-quarter, side and back views plus a small detail strip' }
        'LOC' { 'empty location plate' }
        default { 'prop reference sheet' }
    }
    $characterLine = ''
    if ($Asset.kind -eq 'CHAR') {
        $character = Find-Character $script:Archive ([string]$Asset.en)
        if ($character) {
            $characterLine = 'Locked character sheet: ' + (Get-CharacterBible $script:Archive)
        }
    }
    $prompt = @"
Create one production-ready $kindText prompt body in English for AI short-drama continuity.
Asset: $($Asset.en) ($($Asset.cn))
Locked facts: $($Asset.facts)
Style: $StyleValue
$characterLine
One flowing paragraph, 60-100 words, no headings, no lists, no labels, no placeholders. Include identity or fixed anchors, materials, light and exclusions.
For a character: preserve the locked gender, age, build, hair and one default wardrobe exactly; neutral seamless background; no other people, no text, no watermark, no logo.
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
    $characterBible = Get-CharacterBible $script:Archive
    $prompt = @"
Create one frozen keyframe paragraph in English for a short-drama shot.
Shot ID: $ShotId
Style: $StyleValue
Scene:
$SceneText
Locked assets:
$assetFacts
$characterBible
One instant only: framing, space geography, each on-screen person's position, facing, posture, gaze, hands and held objects, one static performance signal, light, no text, no before/after, no camera movement. 70-110 words, one paragraph, no labels or bullets.
Use only the canonical character names and locked appearance above. Never change a character's gender, age, build, hair or default wardrobe in the keyframe.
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
    $music = ''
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
            $mode = 'music'
            $music = ($value -replace '^(?:>\s*)?non_diegetic_music\s*:\s*', '').Trim()
            continue
        }
        if ($mode -eq 'description') {
            $description += ' ' + $value
        }
        elseif ($mode -eq 'soundscape') {
            $soundscape += ' ' + $value
        }
        elseif ($mode -eq 'music') {
            $music += ' ' + $value
        }
    }
    return [pscustomobject]@{
        Description = ($description -replace '\s+', ' ').Trim()
        Soundscape = ($soundscape -replace '\s+', ' ').Trim()
        Music = ($music -replace '\s+', ' ').Trim()
    }
}

function Get-VideoPrompt {
    param(
        [string]$SceneText,
        [string]$Keyframe,
        [string]$ShotId,
        [string]$StyleValue,
        $SceneAssets,
        [int]$DurationSeconds
    )
    $dialogue = @(Get-SceneDialogue $SceneText)
    $dialogueText = if ($dialogue.Count -gt 0) { $dialogue -join "`n" } else { '(none)' }
    $speakingKeys = @{}
    foreach ($line in $dialogue) {
        if ($line -notmatch '^(.+?):\s*(.+)$') { continue }
        $speaker = $Matches[1].Trim()
        $character = Find-Character $script:Archive $speaker
        $key = if ($character -and $character.name) { Get-PersonKey $character.name } else { Get-PersonKey $speaker }
        if ($key) { $speakingKeys[$key] = $true }
    }
    $assetFacts = Get-AssetFactsText $SceneAssets
    $characterBible = Get-CharacterBible $script:Archive
    $prompt = @"
Write one MiniMax H3 I2VA prompt for a single short-drama shot. The supplied keyframe is the first frame and is fully referenced at 0.00 seconds.
Style: $StyleValue
Shot ID: $ShotId
Duration: $DurationSeconds seconds
Keyframe: $Keyframe
Scene:
$SceneText
Dialogue:
$dialogueText
$characterBible
Locked assets:
$assetFacts
Output exactly three lines in this exact order:
integrated_multimodal_description: [Shot 1] <80-120 English words: style, first-frame anchor, one simple action with trigger/contact/landing, camera motion with amplitude and speed, end state. Use stable speaker IDs (S1), (S2) OUTSIDE the dialogue tag. Every spoken line must be written as "(S1) CANONICAL NAME says: <d>[English] exact line</d>" and the ID must match the character bible. Use ONLY the exact dialogue lines listed above: never add, remove, paraphrase or reassign a line, and never let a non-speaking character speak. Inside <d> put ONLY the language tag and the verbatim line: no speaker name, no square-bracket speaker label, no narration. Never repeat the same line outside <d>. Declare no subtitles or text overlays.>
overall_soundscape: <1-4 English sentences, ambience and physical action sounds only, no dialogue and no music>
non_diegetic_music: <1-3 English sentences describing audience-only score by instrumentation, tempo, rhythm and dynamics; use N/A when there is no non-diegetic music>
"@
    try {
        $raw = Invoke-ModelText -Role 'video' -Prompt $prompt -NumPredict 700 -Attempts 2
        $parsed = Parse-VideoResponse $raw
    }
    catch {
        $parsed = [pscustomobject]@{ Description = ''; Soundscape = ''; Music = '' }
    }

    $description = $parsed.Description
    $soundscape = $parsed.Soundscape
    $music = $parsed.Music
    $description = $description -replace '\[Shot\s+\d+\]', '[Shot 1]'
    $description = [regex]::Replace($description, '<(?!d>|/d>)[^>]*>', '')
    $description = [regex]::Replace($description, '<d>\s*\[([A-Za-z]+)\]\s*([A-Z][A-Za-z0-9 _-]{1,30})\s*:\s*', '<d>[$1] ')
    $description = [regex]::Replace($description, '<d>\s*([A-Z][A-Za-z0-9 _-]{1,30})\s*:\s*', '<d>[English] ')
    $description = [regex]::Replace($description, '<d>\s*\[([A-Z][A-Za-z0-9 _-]+)\]\s*', '<d>[English] ')
    $description = [regex]::Replace($description, '<d>\s*(?!\[[A-Za-z]+\])', '<d>[English] ')
    $description = [regex]::Replace(
        $description,
        '<d>\s*\[([A-Za-z]+)\]\s*(?:English|Chinese|Mandarin|Japanese|Korean|Spanish|French|German)\s+',
        '<d>[$1] ',
        [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
    )
    $description = [regex]::Replace(
        $description,
        '<d>\s*(?:English|Chinese|Mandarin|Japanese|Korean|Spanish|French|German)\s+',
        '<d>[English] ',
        [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
    )
    foreach ($character in @($script:Archive.characters)) {
        if (-not $character) { continue }
        $names = @($character.name) + @($character.aliases)
        foreach ($name in $names) {
            if (-not $name) { continue }
            $escaped = [regex]::Escape([string]$name)
            $description = [regex]::Replace(
                $description,
                '<d>\s*\[([A-Za-z]+)\]\s*' + $escaped + '\s*:\s*',
                '<d>[$1] ',
                [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
            )
        }
    }
    $description = [regex]::Replace($description, '\(S\d+[A-Za-z][^)]*\)', '')
    $description = [regex]::Replace($description, '\(S\d+[A-Za-z]+\b', '')
    $description = [regex]::Replace($description, '\((S\d+)\s+[A-Za-z][^)]*\)', '($1)')
    $existingKeys = @()
    foreach ($tag in [regex]::Matches($description, '<d>([\s\S]*?)</d>')) {
        $tagText = $tag.Groups[1].Value -replace '^\[[^\]]+\]\s*', ''
        $existingKeys += Get-DialogueKey $tagText
    }
    $speakerIdByPerson = Get-CharacterSpeakerIdMap $script:Archive
    $usedIds = @()
    foreach ($idMatch in [regex]::Matches($description, '\(S(\d+)\)')) {
        $usedIds += [int]$idMatch.Groups[1].Value
    }
    $globalMax = 0
    foreach ($value in @($speakerIdByPerson.Values)) {
        if ($value -match '^S(\d+)$') {
            $globalMax = [Math]::Max($globalMax, [int]$Matches[1])
        }
    }
    $usedMax = if ($usedIds.Count -gt 0) {
        ([int](($usedIds | Measure-Object -Maximum).Maximum)) + 1
    }
    else {
        1
    }
    $nextSpeakerId = [Math]::Max($globalMax + 1, $usedMax)
    foreach ($character in @($script:Archive.characters)) {
        if (-not $character) { continue }
        $personKey = Get-PersonKey $character.name
        if (-not $speakerIdByPerson.ContainsKey($personKey)) { continue }
        if (-not $speakingKeys.ContainsKey($personKey)) {
            foreach ($name in @($character.name) + @($character.aliases)) {
                if (-not $name) { continue }
                $escapedName = [regex]::Escape([string]$name)
                $description = [regex]::Replace(
                    $description,
                    '\(S\d+\)(\s*)' + $escapedName + '(?![A-Za-z0-9])',
                    '$1' + [string]$character.name,
                    [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
                )
                $description = [regex]::Replace(
                    $description,
                    '(?<![A-Za-z0-9])' + $escapedName + '(\s*)\(S\d+\)',
                    [string]$character.name + '$1',
                    [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
                )
            }
            continue
        }
        $sid = '(' + [string]$speakerIdByPerson[$personKey] + ')'
        foreach ($name in @($character.name) + @($character.aliases)) {
            if (-not $name) { continue }
            $pattern = '\(S\d+\)(\s*)' + [regex]::Escape([string]$name) + '(?![A-Za-z0-9])'
            $description = [regex]::Replace(
                $description,
                $pattern,
                $sid + '$1' + [string]$character.name,
                [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
            )
            $patternBefore = '(?<![A-Za-z0-9])' + [regex]::Escape([string]$name) + '(\s*)\(S\d+\)'
            $description = [regex]::Replace(
                $description,
                $patternBefore,
                [string]$character.name + '$1' + $sid,
                [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
            )
        }
    }
    foreach ($line in $dialogue) {
        if ($line -notmatch '^(.+?):\s*(.+)$') { continue }
        $speaker = $Matches[1].Trim()
        $text = $Matches[2].Trim()
        $key = Get-DialogueKey $text
        if (-not $key -or $existingKeys -contains $key) { continue }
        foreach ($pattern in @('"' + [regex]::Escape($text) + '"', '“' + [regex]::Escape($text) + '”')) {
            $description = [regex]::Replace(
                $description,
                $pattern,
                ' ',
                [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
            )
        }
        $character = Find-Character $script:Archive $speaker
        $canonicalName = if ($character -and $character.name) { [string]$character.name } else { $speaker }
        $personKey = Get-PersonKey $canonicalName
        if (-not $speakerIdByPerson.ContainsKey($personKey)) {
            $speakerIdByPerson[$personKey] = 'S' + $nextSpeakerId
            $nextSpeakerId++
        }
        $sid = '(' + [string]$speakerIdByPerson[$personKey] + ')'
        $aliases = @()
        if ($character) { $aliases = @($character.aliases) }
        foreach ($name in @($canonicalName) + @($aliases)) {
            if (-not $name) { continue }
            $pattern = '\(S\d+\)(\s*)' + [regex]::Escape([string]$name) + '(?![A-Za-z0-9])'
            $description = [regex]::Replace(
                $description,
                $pattern,
                $sid + '$1' + $canonicalName,
                [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
            )
            $patternBefore = '(?<![A-Za-z0-9])' + [regex]::Escape([string]$name) + '(\s*)\(S\d+\)'
            $description = [regex]::Replace(
                $description,
                $patternBefore,
                $canonicalName + '$1' + $sid,
                [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
            )
        }
        $description += ' ' + $sid + ' ' + $canonicalName + ' says: <d>[English] ' + $text + '</d>.'
        $existingKeys += $key
    }
    $description = [regex]::Replace($description, '<d>\s*\[([A-Za-z]+)\]\s*([A-Z][A-Za-z0-9 _-]{1,30})\s*:\s*', '<d>[$1] ')
    $description = [regex]::Replace($description, '(?<!\()\bS(\d+)\b(?!\))', '(S$1)')
    if ($description -match '<d>' -and $description -notmatch '\(S\d+\)') {
        $description = $description -replace '<d>', '(S1) says: <d>'
    }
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
    if (-not $music -or $music -match '[\u4e00-\u9fa5]') {
        $music = 'N/A'
    }
    return [pscustomobject]@{
        Description = ($description -replace '\s+', ' ').Trim()
        Soundscape = ($soundscape -replace '\s+', ' ').Trim()
        Music = ($music -replace '\s+', ' ').Trim()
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
    $characterBible = Get-CharacterBible $script:Archive
    $prompt = @"
You are closing one episode of a short-drama series. Read the actual generated episode and update the series bible.
Episode: $EpisodeId
State before this episode: $StateBefore
Plan hook: $($Plan.hook)
Plan ending state: $($Plan.state)
Canonical characters (use the correct names and pronouns):
$characterBible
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
CAST: <2-4 concrete personal names who must appear, comma separated; never use role labels such as LEAD, CLERK, MANAGER, RIDER, WITNESS>
LOCATIONS: <places, comma separated>
PROPS: <objects that must stay consistent, comma separated>
HOOK: <unresolved question at the end>
STATE: <concrete ending situation the next episode continues from>
"@
    $raw = Invoke-ModelText -Role 'story' -Prompt $prompt -NumPredict 500 -Attempts 2
    if ($env:SHORTDRAMA_DEBUG) {
        [Console]::Error.WriteLine('[debug] plan raw:')
        [Console]::Error.WriteLine($raw)
    }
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
    $castValue = (& $field 'CAST')
    $castNames = @(Get-ConcreteCastNames -Text $castValue)
    $castRaw = ''
    if ($castNames.Count -eq 0) {
        $castPrompt = @"
This is a CASTING task, not a scene. Do not write beats, dialogue, action or scene headings.
List the 2-4 concrete personal names who must appear in this short-drama episode. Never use role labels such as LEAD, CLERK, MANAGER, RIDER or WITNESS, and never write "The Manager" or "The Clerk": invent a full personal name instead.
Premise: $script:PremiseValue
Episode beats:
$($beats -join "`n")
Output exactly one line and nothing else:
CAST: Kenji Tanaka, Victor Hale
"@
        try {
            $castRaw = Invoke-ModelText -Role 'story' -Prompt $castPrompt -NumPredict 80 -Attempts 2
            if ($env:SHORTDRAMA_DEBUG) {
                [Console]::Error.WriteLine('[debug] cast raw:')
                [Console]::Error.WriteLine($castRaw)
            }
            if ($castRaw -match '(?m)^\s*CAST\s*:\s*(.+)$') {
                $castValue = $Matches[1].Trim()
                $castNames = @(Get-ConcreteCastNames -Text $castValue)
            }
        }
        catch {
            $castValue = ''
            $castNames = @()
        }
    }
    if ($castNames.Count -eq 0) {
        $fallbackNames = @(Get-CastNamesFromText ($raw + "`n" + $castRaw))
        if ($fallbackNames.Count -gt 0) {
            $castNames = @($fallbackNames)
            [Console]::Error.WriteLine('[warn] 模型没有按格式返回 CAST，已从规划文本提取具体人名：' + ($castNames -join ', '))
        }
    }
    if ($castNames.Count -eq 0) {
        throw '规划失败：模型没有返回具体人名（CAST 不能是 LEAD/CLERK 等职能标签）'
    }
    $castValue = $castNames -join ', '
    return [ordered]@{
        title = $title
        beats = @($beats | Select-Object -First $SceneCount)
        cast = [string]$castValue
        locations = (& $field 'LOCATIONS')
        props = (& $field 'PROPS')
        hook = (& $field 'HOOK')
        state = (& $field 'STATE')
    }
}

function Update-CharactersAfterEpisode {
    param([string]$EpisodeId, [string]$ScriptText)
    foreach ($speaker in @(Get-SceneSpeakers $ScriptText)) {
        $character = Find-Character $script:Archive $speaker
        if (-not $character) { continue }
        if (-not $character.firstEp) { $character.firstEp = $EpisodeId }
        $character.lastEp = $EpisodeId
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
    $lines += '## 角色'
    $characters = @(@($script:Archive.characters) | Where-Object { $_ -and $_.name })
    if ($characters.Count -eq 0) {
        $lines += '- 暂无'
    }
    else {
        foreach ($character in $characters) {
            $bits = @()
            if ($character.gender) { $bits += '性别：' + [string]$character.gender }
            if ($character.age) { $bits += '年龄：' + [string]$character.age }
            if ($character.build) { $bits += '体型：' + [string]$character.build }
            if ($character.hair) { $bits += '发型：' + [string]$character.hair }
            if ($character.wardrobe) { $bits += '默认造型：' + [string]$character.wardrobe }
            if ($character.voice) { $bits += '音色：' + [string]$character.voice }
            if ($character.assetId) { $bits += '形象锚点：`' + [string]$character.assetId + '`' }
            $aliases = @($character.aliases | Where-Object { $_ })
            if ($aliases.Count -gt 0) { $bits += '别名：' + ($aliases -join '、') }
            $lines += '- **' + [string]$character.name + '**（' + [string]$character.id + '）'
            if ($bits.Count -gt 0) {
                $lines += '  - ' + ($bits -join '；')
            }
        }
    }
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
    [void](Sync-CharactersFromCast -Archive $script:Archive -CastText ([string]$plan.cast))
    Get-CharacterSheet -Archive $script:Archive -Plan $plan -StateBefore $stateBefore -EpisodeId $EpisodeId
    $canonicalCharacters = @(@($script:Archive.characters) | Where-Object { $_ -and $_.name })
    $castNames = @($canonicalCharacters | ForEach-Object { [string]$_.name } | Select-Object -Unique)
    if ($castNames.Count -eq 0) {
        throw ('角色表为空：' + $EpisodeId + ' 没有可用角色名，拒绝生成。')
    }
    $castLine = $castNames -join ', '
    $characterBible = Get-CharacterBible $script:Archive
    $dialogueBudget = [Math]::Max(4, [int][Math]::Floor($ShotSecondsValue * 2.2))

    [Console]::WriteLine('===== ' + $EpisodeId)
    [Console]::WriteLine('[ep] 生成 ' + $EpisodeId + '：' + $plan.title)
    [Console]::WriteLine('[ep] 前情：' + $stateBefore)
    [Console]::WriteLine('[cast] ' + $castLine)

    $locations = @(
        Get-PlanLocations $plan.locations |
            ForEach-Object { Get-SceneToken $_ '' } |
            Where-Object { $_ } |
            Select-Object -Unique
    )
    $scenes = @()
    for ($sceneIndex = 1; $sceneIndex -le $SceneCountValue; $sceneIndex++) {
        $location = if ($locations.Count -gt 0) { $locations[($sceneIndex - 1) % $locations.Count] } else { 'STREET' }
        $timeOfDay = Get-TimeToken $sceneIndex
        $previousTail = ''
        if ($scenes.Count -gt 0) {
            $previousTail = @($scenes[-1] -split "`r?`n" | Select-Object -Last 3) -join "`n"
        }
        $bible = Get-BibleText $script:Archive $stateBefore
        $styleLine = if ($script:StyleValue) { 'Style: ' + $script:StyleValue + '.' } else { '' }
        $scene = ''
        $lastDialogue = 0
        $lastBodyLines = 0
        $unknownSpeakers = @()
        for ($attempt = 1; $attempt -le 3; $attempt++) {
            $correction = ''
            if ($attempt -gt 1) {
                $correction = "`nCORRECTION: The previous attempt had $lastDialogue dialogue words; the hard budget is $dialogueBudget. Rewrite the entire scene with less dialogue. Use only these speakers, spelled exactly: $castLine. Do not introduce a new speaker."
                if ($unknownSpeakers.Count -gt 0) {
                    $correction += ' Unknown speakers in the previous attempt: ' + ($unknownSpeakers -join ', ') + '.'
                }
                if ($lastBodyLines -lt 3) {
                    $correction += ' The previous attempt had only ' + $lastBodyLines + ' body lines; write at least 3 concrete action/dialogue lines, not a summary.'
                }
            }
            $prompt = @"
Write scene $sceneIndex of $SceneCountValue for episode $EpisodeId of a continuing short-drama series. Work in English.
$styleLine
Premise: $script:PremiseValue
Series bible:
$bible
Canonical characters (use these exact names; never change gender, age or default wardrobe):
$characterBible
Allowed dialogue speakers (exact spelling): $castLine
Dialogue budget for this scene: at most $dialogueBudget words total. Count English words and Chinese characters; this is a hard limit.
Beat to show: $($plan.beats[$sceneIndex - 1])
Suggested location: $location
Suggested time: $timeOfDay
Previous scene tail:
$previousTail
Start with exactly one scene heading in the form:
## $EpisodeId-SC$($sceneIndex.ToString('000')) INT · $location · $timeOfDay
Then write 3-6 lines. Wrap every action line in [ ]. Dialogue is "SPEAKER (optional hint): line" and SPEAKER must be one of the allowed speakers above, never NAME or CONCRETE_NAME. Keep the whole scene's dialogue within the budget. Respect the beat, never restart the story, and end on a changed situation.
$correction
"@
            try {
                $rawScene = Invoke-ModelText -Role 'story' -Prompt $prompt -NumPredict 650 -Attempts 3
            }
            catch {
                throw ('第 ' + $sceneIndex + ' 场生成失败：' + $_.Exception.Message)
            }
            $scene = Normalize-Scene -Raw $rawScene -EpisodeId $EpisodeId -SceneNumber $sceneIndex -Location $location -TimeOfDay $timeOfDay
            $scene = Normalize-SceneSpeakers -SceneText $scene -Archive $script:Archive
            $lastDialogue = Get-DialogueWordCount $scene
            $lastBodyLines = Get-SceneBodyLineCount $scene
            $unknownSpeakers = @(
                Get-SceneSpeakers $scene |
                    Where-Object { -not (Find-Character $script:Archive $_) }
            )
            if ($lastDialogue -le $dialogueBudget -and $unknownSpeakers.Count -eq 0 -and $lastBodyLines -ge 3) {
                break
            }
            [Console]::Error.WriteLine(
                '[retry] ' + $EpisodeId + '-SC' + $sceneIndex.ToString('000') +
                ' 对白 ' + $lastDialogue + '/' + $dialogueBudget + ' 词，正文 ' + $lastBodyLines + ' 行，未登记说话人 ' + $unknownSpeakers.Count + ' 个'
            )
        }
        $scenes += $scene
        [Console]::WriteLine('[scene] ' + $EpisodeId + '-SC' + $sceneIndex.ToString('000') + ' 完成')
    }

    $scriptText = '# ' + $EpisodeId + ' ' + $plan.title + "`n> 前情：" + $stateBefore + "`n`n" + ($scenes -join "`n`n") + "`n"

    $entries = @(Get-AssetEntries -ScriptText $scriptText -Plan $plan -EpisodeId $EpisodeId)
    foreach ($entry in $entries) {
        [void](New-Asset -Archive $script:Archive -Kind $entry.kind -Cn $entry.cn -En $entry.en -Facts $entry.facts)
    }
    foreach ($character in @($script:Archive.characters)) {
        if (-not $character -or -not $character.name) { continue }
        [void](New-Asset -Archive $script:Archive -Kind 'CHAR' -Cn ([string]$character.name) -En ([string]$character.name) -Facts 'Permanent identity anchor, consistent face, build, hair and one outfit; keep the same person across every shot.')
    }
    foreach ($location in @($locations)) {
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
        $imageLines += '- 参考：无外部参考（先生成本图，后续镜头以它为身份/地理/尺度锚点）'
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
        $refParts = @()
        foreach ($asset in $sceneAssets) {
            $purpose = switch ($asset.kind) {
                'CHAR' { '身份' }
                'LOC' { '地理' }
                default { '尺度' }
            }
            $refParts += ([string]$asset.id + '（' + $purpose + '）')
        }
        $refText = if ($refParts.Count -gt 0) { $refParts -join '；' } else { '无外部参考' }
        $imageLines += '- 参考：' + $refText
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
        $sceneAssets = @(Get-SceneAssets -SceneText $scene -Archive $script:Archive)
        $video = Get-VideoPrompt -SceneText $scene -Keyframe $keyframes[$shotId] -ShotId $shotId -StyleValue $script:StyleValue -SceneAssets $sceneAssets -DurationSeconds $ShotSecondsValue
        $characterAssets = @(
            $sceneAssets |
                Where-Object { $_.kind -eq 'CHAR' } |
                ForEach-Object { [string]$_.id }
        )
        $videoLines += '## ' + $motionId
        $videoLines += '- 时长：' + $ShotSecondsValue + 's'
        $videoLines += '- 视觉依据：' + $shotId
        $videoLines += '- 模式：I2VA（首帧）'
        $videoLines += '- 输入参考图：' + $shotId + '（首帧，见 图片提示词.md）'
        $videoLines += '- 角色：' + $(if ($characterAssets.Count -gt 0) { $characterAssets -join '、' } else { '无' })
        $videoLines += ''
        $videoLines += 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.'
        $videoLines += ''
        $videoLines += 'integrated_multimodal_description: ' + $video.Description
        $videoLines += ''
        $videoLines += 'overall_soundscape: ' + $video.Soundscape
        $videoLines += ''
        $videoLines += 'non_diegetic_music: ' + $video.Music
        $videoLines += ''
    }

    $wrap = Get-Wrap -ScriptText $scriptText -Plan $plan -StateBefore $stateBefore -EpisodeId $EpisodeId
    $stage = Join-Path (Join-Path $script:SeriesDir '.staging') ($EpisodeId + '-' + [Guid]::NewGuid().ToString('N'))
    [void][System.IO.Directory]::CreateDirectory($stage)
    Write-Utf8 (Join-Path $stage '剧本.md') $scriptText
    Write-Utf8 (Join-Path $stage '图片提示词.md') (($imageLines -join "`n") + "`n")
    Write-Utf8 (Join-Path $stage '视频提示词.md') (($videoLines -join "`n") + "`n")

    [Console]::WriteLine('[validate] 校验 ' + $EpisodeId)
    $archiveSnapshot = Join-Path $script:TempRoot ($EpisodeId + '-archive.json')
    Write-Utf8 $archiveSnapshot (($script:Archive | ConvertTo-Json -Depth 20) + "`n")
    try {
        Invoke-Validator -StageDir $stage -EpSecondsValue $EpSecondsValue -ShotSecondsValue $ShotSecondsValue -SceneCountValue $SceneCountValue -ArchiveFile $archiveSnapshot | Out-Null
    }
    catch {
        if ($env:SHORTDRAMA_DEBUG) {
            [Console]::Error.WriteLine('[debug] 校验失败，保留 staging：' + $stage)
        }
        else {
            Remove-StagingSafe $stage
        }
        throw ('校验未通过，未发布 ' + $EpisodeId + '：' + $_.Exception.Message)
    }

    $manifest = [ordered]@{
        id = $EpisodeId
        title = $plan.title
        epSeconds = $EpSecondsValue
        duration = $SceneCountValue * $ShotSecondsValue
        scenes = $SceneCountValue
        shotSeconds = $ShotSecondsValue
        style = $script:StyleValue
        generatedAt = (Get-Date).ToString('o')
        modelProfile = $script:ModelProfileValue
        models = $script:ModelModels
        modelConfig = if ($script:ModelConfigFile) { [System.IO.Path]::GetFileName($script:ModelConfigFile) } else { '' }
        validation = 'passed'
    }
    Publish-Episode -StageDir $stage -EpisodeId $EpisodeId -Manifest $manifest

    Update-CharactersAfterEpisode -EpisodeId $EpisodeId -ScriptText $scriptText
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

    $staleLockMs = 2 * 60 * 60 * 1000
    $workbenchLockPath = Join-Path $script:SeriesDir '.lock-workbench'
    $pipelineLockPath = Join-Path $script:SeriesDir '.lock-pipeline'
    if (-not $FromWorkbench -and (Test-Path -LiteralPath $workbenchLockPath)) {
        $fresh = $true
        try {
            $lock = ConvertFrom-Json (Get-Text $workbenchLockPath)
            $started = [int64]$lock.startedAt
            if ($started -gt 0 -and ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $started) -gt $staleLockMs) {
                $fresh = $false
            }
        }
        catch {
            $fresh = $false
        }
        if ($fresh) {
            throw '工作台正在生成这个系列（.lock-workbench），请等它完成，或关闭工作台后重试'
        }
        Remove-Item -LiteralPath $workbenchLockPath -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $pipelineLockPath) {
        $fresh = $true
        try {
            $lock = ConvertFrom-Json (Get-Text $pipelineLockPath)
            $started = [int64]$lock.startedAt
            if ($started -gt 0 -and ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $started) -gt $staleLockMs) {
                $fresh = $false
            }
        }
        catch {
            $fresh = $false
        }
        if ($fresh) {
            throw '这个系列已有生成任务（.lock-pipeline），请稍后再试'
        }
        Remove-Item -LiteralPath $pipelineLockPath -Force -ErrorAction SilentlyContinue
    }
    $script:PipelineLockPath = $pipelineLockPath
    $lockBody = [ordered]@{
        pid = $PID
        startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        mode = if ($FromWorkbench) { 'workbench' } else { 'cli' }
        series = $script:SeriesName
    } | ConvertTo-Json -Compress
    Write-Utf8 $pipelineLockPath ($lockBody + "`n")

    if ($ModelConfigFile) {
        $script:ModelConfigFile = [System.IO.Path]::GetFullPath($ModelConfigFile)
        if (-not (Test-Path -LiteralPath $script:ModelConfigFile)) {
            throw '模型快照不存在：' + $script:ModelConfigFile
        }
        try {
            $snapshot = ConvertFrom-Json (Get-Text $script:ModelConfigFile)
            $script:ModelProfileValue = if ($ModelProfile) { $ModelProfile } elseif ($snapshot.id) { [string]$snapshot.id } else { [string]$snapshot.name }
            if ($snapshot.models) {
                $script:ModelModels.story = [string]$snapshot.models.story
                $script:ModelModels.image = [string]$snapshot.models.image
                $script:ModelModels.video = [string]$snapshot.models.video
            }
        }
        catch {
            if (-not $ModelProfile) {
                throw '模型快照 JSON 解析失败：' + $_.Exception.Message
            }
        }
    }
    elseif ($ModelProfile) {
        $script:ModelProfileValue = $ModelProfile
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
            characters = @()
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
        if (-not $script:Archive.characters) { $script:Archive.characters = @() }
        if (-not $script:Archive.assets) { $script:Archive.assets = @() }
        if (-not $script:Archive.episodes) { $script:Archive.episodes = @() }
        if ($Premise.Trim() -and $script:Archive.premise -ne $Premise.Trim()) {
            [Console]::Error.WriteLine('[warn] 系列梗概已更新，后续集将使用新梗概')
            $script:Archive.premise = $Premise.Trim()
        }
    }
    if (@($script:Archive.characters).Count -eq 0 -and @($script:Archive.assets).Count -gt 0) {
        foreach ($asset in @($script:Archive.assets)) {
            if (-not $asset -or $asset.kind -ne 'CHAR') { continue }
            $name = if ($asset.en) { [string]$asset.en } else { [string]$asset.cn }
            if (-not $name) { continue }
            $character = New-Character $script:Archive $name
            if ($character -and -not $character.assetId) {
                $character.assetId = [string]$asset.id
            }
            if ($character -and $asset.aliases) {
                foreach ($alias in @($asset.aliases)) {
                    if ($alias -and -not (@($character.aliases) -contains [string]$alias)) {
                        $character.aliases = @(@($character.aliases) + [string]$alias)
                    }
                }
            }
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
    if ($script:SeriesDir -and -not $env:SHORTDRAMA_DEBUG) {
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
    if ($script:PipelineLockPath -and (Test-Path -LiteralPath $script:PipelineLockPath)) {
        Remove-Item -LiteralPath $script:PipelineLockPath -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $script:TempRoot -Recurse -Force -ErrorAction SilentlyContinue
}

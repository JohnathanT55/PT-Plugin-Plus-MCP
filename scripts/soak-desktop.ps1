# A finite Windows acceptance run. Does not start or stop the user's desktop service.
[CmdletBinding()]
param(
    [string] $Directory = (Join-Path $PSScriptRoot '..\dist\windows-x64'),
    [Parameter(Mandatory)][ValidateRange(1024,65535)][int] $Port,
    [Parameter(Mandatory)][string] $OutputFile,
    [ValidateRange(5,600)][int] $IntervalSeconds = 60,
    [ValidateRange(1,120)][int] $ProbeEvery = 10,
    [DateTimeOffset] $Until
)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path -LiteralPath $Directory).Path
$exe = Join-Path $root 'PTPP-MCP.exe'
$workerPath = Join-Path $root 'runtime\node.exe'
$probe = Join-Path $PSScriptRoot 'desktop-probe.mjs'
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$path = [IO.Path]::GetFullPath($OutputFile)
if (Test-Path -LiteralPath $path) { throw 'Choose a new output file per run.' }
if ($PSBoundParameters.ContainsKey('Until') -and $Until -le [DateTimeOffset]::UtcNow) { throw 'Until must be in the future.' }
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
$utf8 = [Text.UTF8Encoding]::new($false)
$tray = $null
$worker = $null
$round = 0
$sampleTime = [DateTimeOffset]::UtcNow
$nextProbe = $sampleTime
$http = [System.Net.Http.HttpClientHandler]::new()
$http.UseProxy = $false
$http.AllowAutoRedirect = $false
$client = [System.Net.Http.HttpClient]::new($http)
$client.Timeout = [TimeSpan]::FromSeconds(4)
try {
    while ($true) {
        $now = [DateTimeOffset]::UtcNow
        if ($round -eq 0) {
            $sampleTime = $now
            if (!$PSBoundParameters.ContainsKey('Until')) { $Until = $now.AddHours(24) }
        }
        $lastSample = $now -ge $Until
        $sample = [ordered]@{ utc=$now.ToString('o'); index=$round; status='unavailable' }
        $checking = 'process'
        try {
            if (!$tray -or $tray.HasExited) {
                if ($tray) { $tray.Dispose() }
                $tray = $null
                $matchesByPath = @(Get-Process -Name PTPP-MCP -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })
                if ($matchesByPath.Count -ne 1) { throw 'No unique tray' }
                $tray = $matchesByPath[0]
                if ($worker) { $worker.Dispose(); $worker = $null }
            }
            if (!$worker -or $worker.HasExited) {
                if ($worker) { $worker.Dispose() }
                $worker = $null
                $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($tray.Id) AND Name='node.exe'" |
                    Where-Object { $_.ExecutablePath -eq $workerPath })
                if ($children.Count -ne 1) { throw 'No unique worker' }
                $worker = Get-Process -Id $children[0].ProcessId
                $nextProbe = $now
            }
            $tray.Refresh()
            $worker.Refresh()
            $sample.traySince = $tray.StartTime.ToUniversalTime().ToString('o')
            $sample.workerSince = $worker.StartTime.ToUniversalTime().ToString('o')
            $sample.trayPrivate = $tray.PrivateMemorySize64
            $sample.workerPrivate = $worker.PrivateMemorySize64
            $sample.trayWs = $tray.WorkingSet64
            $sample.workerWs = $worker.WorkingSet64
            $sample.handles = $worker.HandleCount
            $sample.trayHandles = $tray.HandleCount
            $sample.cpuSeconds = ($tray.TotalProcessorTime + $worker.TotalProcessorTime).TotalSeconds
            $checking = 'health'
            $watch = [Diagnostics.Stopwatch]::StartNew()
            $json = $client.GetStringAsync("http://127.0.0.1:$Port/health").GetAwaiter().GetResult() | ConvertFrom-Json
            $sample.healthMs = $watch.ElapsedMilliseconds
            if (!$json.ok -or $json.service -ne 'pt-plugin-plus-mcp' -or $json.protocol -ne 1) { throw 'Unrecognized bridge' }
            $sample.status = 'healthy'
            if ($now -ge $nextProbe -or $lastSample) {
                $checking = 'owner'
                $listener = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
                if ($listener.Count -ne 1 -or $listener[0].OwningProcess -ne $worker.Id) { throw 'Changed listener' }
                $checking = 'probe'
                $record = & $node $probe $root
                $sample.probe = $record | ConvertFrom-Json
                if (!$sample.probe.status) { throw 'Missing report' }
                $nextProbe = $now.AddSeconds([Math]::Max(1, $IntervalSeconds * $ProbeEvery - 1))
            }
        } catch {
            $sample.status = $checking + '-error'
        }
        [IO.File]::AppendAllText($path, (($sample | ConvertTo-Json -Depth 5 -Compress) + [Environment]::NewLine), $utf8)
        if ($round -eq 0) { Write-Output ('Sampling started ' + $sample.status + ' ' + $sample.probe.status) }
        $round++
        if ($lastSample) { break }
        $sampleTime = $sampleTime.AddSeconds($IntervalSeconds)
        if ($sampleTime -gt $Until) { $sampleTime = $Until }
        # After a long pause take one fresh observation, never backfill missed minutes.
        $remaining = ($sampleTime - [DateTimeOffset]::UtcNow).TotalMilliseconds
        if ($remaining -le 0) { $sampleTime = [DateTimeOffset]::UtcNow }
        while ($remaining -gt 0) {
            Start-Sleep -Milliseconds ([int][Math]::Ceiling($remaining))
            $remaining = ($sampleTime - [DateTimeOffset]::UtcNow).TotalMilliseconds
        }
    }
} finally {
    $client.Dispose()
    if ($worker) { $worker.Dispose() }
    if ($tray) { $tray.Dispose() }
}
Write-Output "Sampling complete ($round observations)"

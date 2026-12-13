# Read-only Windows counters for an already-running, unpacked desktop build.
[CmdletBinding()]
param(
    [string] $Directory = (Join-Path $PSScriptRoot '..\dist\windows-x64'),
    [ValidateRange(3, 3601)][int] $Samples = 31,
    [ValidateRange(250, 60000)][int] $IntervalMs = 2100
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $Directory).Path
$trayPath = Join-Path $root 'PTPP-MCP.exe'
$workerPath = Join-Path $root 'runtime\node.exe'
$trays = @(Get-Process -Name PTPP-MCP -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $trayPath })
if ($trays.Count -ne 1) { throw 'Start the selected desktop package before measuring.' }
$tray = $trays[0]
$workerIds = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($tray.Id) AND Name='node.exe'" |
    Where-Object { $_.ExecutablePath -eq $workerPath } | Select-Object -ExpandProperty ProcessId)
if ($workerIds.Count -ne 1) { throw 'Expected one dedicated desktop worker.' }
$worker = Get-Process -Id $workerIds[0]
$timer = [Diagnostics.Stopwatch]::StartNew()
$rows = for ($i = 0; $i -lt $Samples; $i++) {
    if ($i -gt 0) { Start-Sleep -Milliseconds $IntervalMs }
    $tray.Refresh()
    $worker.Refresh()
    if ($tray.HasExited -or $worker.HasExited) { throw 'Desktop process changed. Please repeat the sample.' }
    [PSCustomObject]@{
        Seconds = $timer.Elapsed.TotalSeconds
        PrivateMiB = ($tray.PrivateMemorySize64 + $worker.PrivateMemorySize64) / 1MB
        WorkingSetMiB = ($tray.WorkingSet64 + $worker.WorkingSet64) / 1MB
        TrayPrivateMiB = $tray.PrivateMemorySize64 / 1MB
        TrayWorkingSetMiB = $tray.WorkingSet64 / 1MB
        BridgePrivateMiB = $worker.PrivateMemorySize64 / 1MB
        BridgeWorkingSetMiB = $worker.WorkingSet64 / 1MB
        CpuSeconds = ($tray.TotalProcessorTime + $worker.TotalProcessorTime).TotalSeconds
    }
}
$elapsed = $rows[-1].Seconds - $rows[0].Seconds
Write-Output ([PSCustomObject]@{
    Samples = $Samples
    Seconds = [Math]::Round($elapsed, 2)
    SingleCorePercent = [Math]::Round(100 * ($rows[-1].CpuSeconds - $rows[0].CpuSeconds) / $elapsed, 3)
})
foreach ($field in 'PrivateMiB', 'WorkingSetMiB', 'TrayPrivateMiB', 'TrayWorkingSetMiB', 'BridgePrivateMiB', 'BridgeWorkingSetMiB') {
    $values = @($rows.$field | Sort-Object)
    $a = [int][Math]::Floor(($Samples - 1) / 2)
    $b = [int][Math]::Floor($Samples / 2)
    [PSCustomObject]@{
        Counter = $field
        Median = [Math]::Round(($values[$a] + $values[$b]) / 2, 2)
        Min = [Math]::Round($values[0], 2)
        Max = [Math]::Round($values[-1], 2)
    }
}

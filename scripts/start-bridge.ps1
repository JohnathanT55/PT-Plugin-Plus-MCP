$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
Push-Location -LiteralPath $repo
try {
  $port = & $node --env-file-if-exists=.env -p 'Number(process.env.PTPP_MCP_BRIDGE_PORT || 19799)'
  if ($LASTEXITCODE -ne 0 -or $port -notmatch '^[0-9]+$' -or [int]$port -lt 1 -or [int]$port -gt 65535) {
    throw "Invalid PTPP MCP bridge port."
  }
} finally {
  Pop-Location
}
if (Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction SilentlyContinue) {
  throw "Port $port is already in use. Check the running service before starting another bridge."
}
$log = Join-Path $repo "logs\bridge.err.log"
$nodeArgs = @("--env-file-if-exists=.env", "--import", "tsx", "scripts/bridge-worker.mjs")
$proc = Start-Process -FilePath $node -ArgumentList $nodeArgs -WorkingDirectory $repo -WindowStyle Hidden -PassThru
try {
  $deadline = [DateTime]::UtcNow.AddSeconds(15)
  do {
    if ($proc.WaitForExit(150)) { throw "Bridge exited during startup. Check $log" }
    $listener = Get-NetTCPConnection -LocalPort ([int]$port) -LocalAddress 127.0.0.1 -State Listen -ErrorAction SilentlyContinue
    if ($listener -and $listener.OwningProcess -eq $proc.Id -and !$proc.HasExited) {
      Write-Host "PTPP MCP bridge started on port $port (PID $($proc.Id)). Logs: $log"
      return
    }
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "Bridge did not start in time. Check $log"
} catch {
  if (!$proc.HasExited) { $proc.Kill() }
  throw
} finally {
  $proc.Dispose()
}

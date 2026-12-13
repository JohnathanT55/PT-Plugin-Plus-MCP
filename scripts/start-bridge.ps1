$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -ErrorAction Stop).Source
$logDir = Join-Path $repo "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stdout = Join-Path $logDir "bridge.out.log"
$stderr = Join-Path $logDir "bridge.err.log"
$nodeArgs = @(
  "--env-file-if-exists=.env",
  "--import", "tsx", "src/main.ts"
)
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
$proc = Start-Process -FilePath $node -ArgumentList $nodeArgs -WorkingDirectory $repo -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
if ($proc.WaitForExit(1200)) { throw "Bridge exited during startup. Check $stderr" }
Write-Host "PTPP MCP bridge started on port $port (PID $($proc.Id)). Logs: $stderr"

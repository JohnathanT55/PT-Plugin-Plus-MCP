# Run on Windows x64 with no installed copy. The portable tray can stay running.
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or -not [Environment]::Is64BitProcess) { throw 'Use 64-bit PowerShell on Windows.' }
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath "$root\package.json" -Raw | ConvertFrom-Json).version
$setup = "$root\dist\PT-Plugin-Plus-MCP-v$version-windows-x64-setup.exe"
$source = "$root\dist\windows-x64"
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PTPP-MCP_is1'
$link = Join-Path ([Environment]::GetFolderPath('Programs')) 'PTPP-MCP.lnk'
if ((Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $link)) {
    throw 'An existing PTPP-MCP installation or Start menu shortcut was found. Test skipped to protect it.'
}
$files = @(Get-ChildItem -LiteralPath $source -File -Recurse)
if (!(Test-Path -LiteralPath "$source\web\index.html") -or !(Test-Path -LiteralPath $setup)) {
    throw 'Build the desktop and setup packages before testing.'
}
$sum = (Get-FileHash -LiteralPath $setup).Hash.ToLowerInvariant()
if ((Get-Content -LiteralPath "$setup.sha256" -Raw).Trim() -cne "$sum  $(Split-Path -Leaf $setup)") {
    throw 'Setup checksum mismatch.'
}

function Invoke-InstallerStep([string]$Path, [string]$Options, [switch]$Reject) {
    $process = Start-Process -FilePath $Path -WindowStyle Hidden -Wait -PassThru -ArgumentList (
        "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- " + $Options)
    if ($Reject) {
        if ($process.ExitCode -ne 7) { throw "Expected PrepareToInstall to refuse, got $($process.ExitCode)" }
    } elseif ($process.ExitCode -ne 0) { throw "$Path exited with $($process.ExitCode)" }
}

$temp = [IO.Directory]::CreateTempSubdirectory('PTPP 安装测试 ').FullName
$app = Join-Path $temp '桌面助手 x64'
$uninstall = "$app\unins000.exe"
$marker = "$app\keep.txt"
# A tiny synthetic predecessor exercises upgrade detection on this project's first release.
$previous = Join-Path $temp 'previous'
$compiler = if ($env:ISCC) { $env:ISCC } else { 'ISCC.exe' }
try {
    [IO.Directory]::CreateDirectory("$previous\web") | Out-Null
    Set-Content -LiteralPath "$previous\web\index.html" -Value 'previous'
    & $compiler /Q "/O$temp" /Fprevious-setup /DAppVersion=0.9.0 "/DPayload=$previous" "$root\desktop\windows\installer.iss"
    if ($LASTEXITCODE) { throw 'Cannot compile the upgrade fixture.' }
    [IO.Directory]::CreateDirectory($app) | Out-Null
    Set-Content -LiteralPath $marker -Value 'keep'
    Invoke-InstallerStep $setup ('/DIR="' + $app + '"') -Reject
    if ((Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $uninstall) -or
        (Get-Content -LiteralPath $marker -Raw).Trim() -ne 'keep') { throw 'Nonempty folder was modified.' }
    Remove-Item -LiteralPath $marker
    Write-Output 'PASS existing non-installation folder refused'
    Invoke-InstallerStep "$temp\previous-setup.exe" ('/DIR="' + $app + '"')
    if ((Get-ItemProperty -LiteralPath $key).DisplayVersion -ne '0.9.0' -or
        (Get-Content -LiteralPath "$app\web\index.html" -Raw).Trim() -ne 'previous') {
        throw 'Upgrade fixture failed to install.'
    }
    Set-Content -LiteralPath $marker -Value 'keep'
    foreach ($step in 'upgrade', 'repair') {
        if ($step -eq 'repair') {
            Set-Content -LiteralPath "$app\web\index.html" -Value 'damaged'
            $locked = [IO.File]::OpenRead("$app\runtime\node.exe")
            try {
                Invoke-InstallerStep $setup ('/DIR="' + $app + '"') -Reject
                if ((Get-Content -LiteralPath "$app\web\index.html" -Raw).Trim() -ne 'damaged') {
                    throw 'Updated files before checking for an in-use runtime.'
                }
                Write-Output 'PASS locked runtime refused before changing files'
            } finally { $locked.Dispose() }
        }
        Invoke-InstallerStep $setup
        $entry = Get-ItemProperty -LiteralPath $key
        if ($entry.DisplayVersion -ne $version -or $entry.UninstallString.Trim('"') -ne $uninstall) {
            throw 'Unexpected uninstall registration.'
        }
        if (!(Test-Path -LiteralPath $link) -or
            (New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath -ne "$app\PTPP-MCP.exe") {
            throw 'Incorrect Start menu shortcut.'
        }
        foreach ($file in $files) {
            $installed = Join-Path $app ([IO.Path]::GetRelativePath($source, $file.FullName))
            if ((Get-FileHash -LiteralPath $installed).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
                throw "Unexpected content in $installed"
            }
        }
        Write-Output "PASS $step v$version, $($files.Count) files, registration and shortcut"
    }
} finally {
    if (Test-Path -LiteralPath $uninstall) { Invoke-InstallerStep $uninstall }
}
if ((Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $link) -or
    (Get-Content -LiteralPath $marker -Raw).Trim() -ne 'keep' -or
    @(Get-ChildItem -LiteralPath $app -Force).Count -ne 1) {
    throw "Uninstall did not preserve only the user file. Inspect $app"
}
Remove-Item -LiteralPath $marker
Remove-Item -LiteralPath "$temp\previous-setup.exe", "$previous\web\index.html"
[IO.Directory]::Delete("$previous\web")
[IO.Directory]::Delete($previous)
[IO.Directory]::Delete($app)
[IO.Directory]::Delete($temp)
Write-Output 'PASS uninstall, user file preserved'

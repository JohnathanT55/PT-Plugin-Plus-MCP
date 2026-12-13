; Compiled by scripts/build-installer.mjs from a checked, freshly extracted ZIP.
[Setup]
AppId=PTPP-MCP
AppName=PTPP-MCP
AppVersion={#AppVersion}
AppPublisher=PT-Plugin-Plus
AppPublisherURL=https://github.com/JohnathanT55/PT-Plugin-Plus-MCP
VersionInfoVersion={#AppVersion}.0
VersionInfoProductName=PT-Plugin-Plus MCP
VersionInfoDescription=PTPP-MCP Setup
SetupArchitecture=x64
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\PTPP-MCP
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\PTPP-MCP.exe
SetupIconFile=Tray.ico
WizardStyle=modern dynamic
; Start in the first listed language even on English Windows and on upgrades.
LanguageDetectionMethod=none
UsePreviousLanguage=no
ShowLanguageDialog=yes
Compression=lzma2/normal
SolidCompression=yes
CloseApplications=no
RestartApplications=no
OutputBaseFilename=PT-Plugin-Plus-MCP-v{#AppVersion}-windows-x64-setup

[Languages]
Name: "zh"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
zh.InUse=请先退出此目录中的 PTPP-MCP 托盘程序和使用随包运行时的客户端，然后重试。
en.InUse=Exit the PTPP-MCP tray and clients using this installation before trying again.
zh.Occupied=请选择空目录。请勿覆盖绿色版或个人文件。
en.Occupied=Choose an empty folder to keep portable copies and personal files intact.
zh.Launch=运行 PTPP-MCP（如需导入旧配置，请先保持未勾选）
en.Launch=Launch PTPP-MCP (leave unchecked to import existing settings first)

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{userprograms}\PTPP-MCP"; Filename: "{app}\PTPP-MCP.exe"; WorkingDir: "{app}"
Name: "{userdesktop}\PTPP-MCP"; Filename: "{app}\PTPP-MCP.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\PTPP-MCP.exe"; Description: "{cm:Launch}"; Flags: nowait postinstall skipifsilent unchecked

[Code]
function Busy(const FileName: String): Boolean;
var
  Stream: TFileStream;
begin
  Result := False;
  if not FileExists(FileName) then Exit;
  try
    Stream := TFileStream.Create(FileName, fmOpenReadWrite or fmShareDenyNone);
    Stream.Free;
  except
    Result := True;
  end;
end;

function InUse: Boolean;
begin
  Result := Busy(ExpandConstant('{app}\PTPP-MCP.exe')) or
    Busy(ExpandConstant('{app}\runtime\node.exe')) or
    Busy(ExpandConstant('{app}\app\protect.exe'));
end;

function Occupied(const Folder: String): Boolean;
var
  Item: TFindRec;
begin
  Result := False;
  if FindFirst(AddBackslash(Folder) + '*', Item) then
  try
    repeat
      if (Item.Name <> '.') and (Item.Name <> '..') then begin
        Result := True;
        Exit;
      end;
    until not FindNext(Item);
  finally
    FindClose(Item);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Folder, Previous: String;
begin
  Result := '';
  Folder := ExpandConstant('{app}');
  if Occupied(Folder) and
    (not RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\PTPP-MCP_is1',
       'InstallLocation', Previous) or (CompareText(AddBackslash(Previous), AddBackslash(Folder)) <> 0)) then
    Result := CustomMessage('Occupied')
  else if InUse then
    Result := CustomMessage('InUse');
end;

function InitializeUninstall: Boolean;
begin
  Result := not InUse;
  if not Result then
    SuppressibleMsgBox(CustomMessage('InUse'), mbError, MB_OK, IDOK);
end;

const
  RunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Command: String;
begin
  { A portable instance can own the same startup value. Keep its registration. }
  if (CurUninstallStep = usPostUninstall) and
     RegQueryStringValue(HKCU, RunKey, 'PTPP-MCP', Command) and
     (CompareText(Command, ExpandConstant('"{app}\PTPP-MCP.exe" --background')) = 0) then
    RegDeleteValue(HKCU, RunKey, 'PTPP-MCP');
end;

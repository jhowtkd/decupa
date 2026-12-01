[Setup]
AppId={{C5943204-E138-4F0F-BB61-E4BD8BDDB6CF}
AppName=Decupa para DaVinci Resolve
AppPublisher=Decupa
AppVersion={#BuildVersion}
DefaultDirName={localappdata}\Programs\Decupa Resolve
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
SetupArchitecture=x64
ArchitecturesAllowed=x64os
MinVersion=10.0.22000
UninstallDisplayName=Decupa para DaVinci Resolve
OutputBaseFilename=Decupa-Resolve-Windows-x64
SolidCompression=yes
CloseApplications=no

[Languages]
Name: ptbr; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: ignoreversion
Source: "{tmp}\Decupa.lua"; DestDir: "{userappdata}\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility"; Flags: external ignoreversion uninsneveruninstall

[Icons]
Name: "{userprograms}\Decupa para Resolve"; Filename: "{app}\pythonw.exe"; Parameters: "-B ""{app}\davinci-sidecar.py"""; WorkingDir: "{app}"
Name: "{userstartup}\Decupa para Resolve"; Filename: "{app}\pythonw.exe"; Parameters: "-B ""{app}\davinci-sidecar.py"""; WorkingDir: "{app}"

[Run]
Filename: "{app}\pythonw.exe"; Parameters: "-B ""{app}\davinci-sidecar.py"""; WorkingDir: "{app}"; Description: "Iniciar o Decupa"; Flags: nowait postinstall skipifsilent

[Code]
const
  StopEvent = 'Local\Decupa.Resolve.Encerrar';
  AppPath = 'Software\Microsoft\Windows\CurrentVersion\App Paths\Resolve.exe';

function OpenStopEvent(Access: Cardinal; InheritHandle: Integer; Name: string): THandle;
  external 'OpenEventW@kernel32.dll stdcall';
function SignalStop(Handle: THandle): Integer;
  external 'SetEvent@kernel32.dll stdcall';
function CloseStopEvent(Handle: THandle): Integer;
  external 'CloseHandle@kernel32.dll stdcall';

function InitializeSetup: Boolean;
var
  Exe: string;
begin
  Result := FileExists(ExpandConstant('{pf}\Blackmagic Design\DaVinci Resolve\Resolve.exe')) or
    (RegQueryStringValue(HKLM64, AppPath, '', Exe) and FileExists(Exe)) or
    (RegQueryStringValue(HKCU, AppPath, '', Exe) and FileExists(Exe));
  if not Result then
    SuppressibleMsgBox('O DaVinci Resolve não foi encontrado. Instale o Resolve Studio para Windows x64 e execute este instalador novamente.',
      mbError, MB_OK, IDOK);
end;

procedure InitializeWizard;
begin
  WizardForm.WelcomeLabel2.Caption :=
    'Feche o DaVinci Resolve antes de continuar. Após a instalação, abra um projeto no Resolve Studio e escolha Workspace > Scripts > Decupa.';
end;

function StopHelper: Boolean;
var
  Handle: THandle;
  Attempt: Integer;
begin
  for Attempt := 1 to 100 do begin
    Handle := OpenStopEvent(2, 0, StopEvent);
    if Handle = 0 then begin
      Result := True;
      Exit;
    end;
    SignalStop(Handle);
    CloseStopEvent(Handle);
    Sleep(100);
  end;
  Result := False;
end;

function ManageMenu(RuntimeDir: string; Action: string): Boolean;
var
  ExitCode: Integer;
begin
  Result := Exec(RuntimeDir + '\pythonw.exe',
    '-B ' + AddQuotes(RuntimeDir + '\davinci-sidecar.py') + ' ' + Action,
    RuntimeDir, SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

function PrepareToInstall(var NeedsRestart: Boolean): string;
begin
  Result := '';
  if not StopHelper then begin
    Result := 'O Decupa ainda está em uso. Aguarde o trabalho atual terminar e tente novamente.';
    Exit;
  end;
  ExtractTemporaryFiles('{app}\*');
  if not ManageMenu(ExpandConstant('{tmp}') + '\{app}',
      '--instalar ' + AddQuotes(ExpandConstant('{tmp}\Decupa.lua'))) then
    Result := 'Não consegui registrar o Decupa no Resolve. Confira se já existe um Decupa.lua na pasta de scripts e consulte %LOCALAPPDATA%\Decupa Resolve\decupa.log.';
end;

function InitializeUninstall: Boolean;
begin
  Result := StopHelper and ManageMenu(ExpandConstant('{app}'), '--remover');
  if not Result then
    SuppressibleMsgBox('Não consegui remover o script do Decupa. Feche o Resolve, aguarde o trabalho atual terminar e tente novamente. Consulte %LOCALAPPDATA%\Decupa Resolve\decupa.log.',
      mbError, MB_OK, IDOK);
end;

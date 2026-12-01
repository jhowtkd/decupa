param(
    [Parameter(Mandatory)][string]$Compiler,
    [string]$Version = '0.1.0',
    [string]$OutputDir = "$PSScriptRoot\..\..\dist\resolve-windows"
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$build = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ("decupa-build-" + [guid]::NewGuid()))
try {
    $archive = Join-Path $build 'python.zip'
    $payload = Join-Path $build 'payload'
    Invoke-WebRequest -Uri 'https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip' -OutFile $archive
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38') {
        throw 'SHA-256 inesperado no Python embutido.'
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $payload
    foreach ($file in @('davinci-sidecar.py', 'davinci_windows.py', 'davinci-janela.html')) {
        Copy-Item -LiteralPath (Join-Path "$PSScriptRoot\.." $file) -Destination $payload
    }
    $out = New-Item -ItemType Directory -Force -Path $OutputDir
    & $Compiler "/DBuildVersion=$Version" "/DPayload=$payload" "/O$($out.FullName)" "$PSScriptRoot\Decupa.iss"
    if ($LASTEXITCODE -ne 0) { throw "Falha ao compilar o instalador: $LASTEXITCODE" }
    Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $out.FullName 'Decupa-Resolve-Windows-x64.exe')
} finally {
    Remove-Item -LiteralPath $build.FullName -Recurse -Force
}

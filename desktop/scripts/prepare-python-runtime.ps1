# Prepares a self-contained, zero-dependency Windows x64 Python 3.12 runtime
# under desktop/runtime-python/ for Electron NSIS standalone installer packaging.
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DesktopDir = Split-Path -Parent $ScriptDir
$RepoRoot = Split-Path -Parent $DesktopDir
$OutDir = Join-Path $DesktopDir "runtime-python"
$CacheDir = Join-Path $env:TEMP "argus-python-embed-cache"
$PyVer = "3.12.10"
$ZipName = "python-$PyVer-embed-amd64.zip"
$ZipPath = Join-Path $CacheDir $ZipName
$VenvPy = Join-Path $RepoRoot ".venv\Scripts\python.exe"
$BackendDir = Join-Path $RepoRoot "backend"

if (-not (Test-Path $VenvPy)) {
    throw "Repository .venv python not found at $VenvPy"
}

New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null

if (-not (Test-Path $ZipPath) -or (Get-Item $ZipPath).Length -lt 5MB) {
    $urls = @(
        "https://registry.npmmirror.com/-/binary/python/$PyVer/$ZipName",
        "https://www.python.org/ftp/python/$PyVer/$ZipName"
    )
    $downloaded = $false
    foreach ($u in $urls) {
        Write-Host "[prepare-python] Downloading $u ..."
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -Uri $u -OutFile $ZipPath -TimeoutSec 60 -UseBasicParsing
            if ((Test-Path $ZipPath) -and (Get-Item $ZipPath).Length -gt 5MB) {
                $downloaded = $true
                break
            }
        } catch {
            Write-Warning "Download failed from $u : $_"
        }
    }
    if (-not $downloaded) {
        throw "Failed to download $ZipName from all mirrors"
    }
}

Write-Host "[prepare-python] Extracting $ZipName -> $OutDir"
if (Test-Path $OutDir) {
    Remove-Item -Recurse -Force $OutDir
}
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
Expand-Archive -Path $ZipPath -DestinationPath $OutDir -Force

# Configure python312._pth so site-packages & packaged ../backend are always importable
$PthFile = Join-Path $OutDir "python312._pth"
@(
    "python312.zip"
    "."
    "..\backend"
    "Lib\site-packages"
    "import site"
) | Set-Content -Path $PthFile -Encoding ASCII

$SitePackages = Join-Path $OutDir "Lib\site-packages"
New-Item -ItemType Directory -Path $SitePackages -Force | Out-Null

# Build filtered production-only requirements file (exclude pytest/dev tools, ensure orjson included)
$ProdReq = Join-Path $CacheDir "requirements-prod.txt"
$rawLines = Get-Content (Join-Path $BackendDir "requirements.txt")
$prodLines = @()
foreach ($line in $rawLines) {
    $trim = $line.Trim()
    if (-not $trim -or $trim.StartsWith("#")) { continue }
    if ($trim -match "^pytest($|[-=<>!])") { continue }
    $prodLines += $trim
}
if (-not ($prodLines | Where-Object { $_ -match "^orjson" })) {
    $prodLines += "orjson>=3.10.0,<4.0.0"
}
$prodLines | Set-Content -Path $ProdReq -Encoding UTF8

Write-Host "[prepare-python] Installing production wheels into $SitePackages ..."
$pipArgs = @(
    "-m", "pip", "install",
    "--no-compile",
    "--upgrade",
    "--target", $SitePackages,
    "--platform", "win_amd64",
    "--python-version", "3.12",
    "--implementation", "cp",
    "--only-binary=:all:",
    "-r", $ProdReq
)
& $VenvPy @pipArgs
if ($LASTEXITCODE -ne 0) {
    Write-Warning "[prepare-python] Strict binary-only install failed; retrying with pure-python sdist fallback..."
    & $VenvPy -m pip install --no-compile --upgrade --target $SitePackages -r $ProdReq
    if ($LASTEXITCODE -ne 0) {
        throw "pip install into bundled runtime failed with exit code $LASTEXITCODE"
    }
}

# Remove __pycache__ & stray *.pyc to keep installer compact
Get-ChildItem -Path $OutDir -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem -Path $OutDir -Recurse -File -Include "*.pyc","*.pyo" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

# Verify bundled python works completely standalone (clean PATH, imports app.main + all deps)
$BundledPy = Join-Path $OutDir "python.exe"
Write-Host "[prepare-python] Verifying bundled runtime standalone import of app.main ..."
$oldPath = $env:PATH
$oldPyPath = $env:PYTHONPATH
try {
    $env:PATH = "C:\Windows\System32;C:\Windows"
    $env:PYTHONPATH = ""
    Push-Location $BackendDir
    & $BundledPy -c "import os, sys; sys.path.insert(0, os.getcwd()); import fastapi, uvicorn, sqlalchemy, aiosqlite, greenlet, pydantic, pydantic_settings, email_validator, jwt, bcrypt, httpx, asyncssh, cryptography, dotenv, multipart, orjson, tree_sitter, tree_sitter_go, tree_sitter_java, tree_sitter_javascript, tree_sitter_typescript; import app.main; print('BUNDLED_PYTHON_OK', sys.executable, sys.version.split()[0])"
    $checkCode = $LASTEXITCODE
    Pop-Location
    if ($checkCode -ne 0) {
        throw "Bundled python verification failed with exit code $checkCode"
    }
} finally {
    $env:PATH = $oldPath
    $env:PYTHONPATH = $oldPyPath
}

$totalBytes = (Get-ChildItem -Path $OutDir -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host ("[prepare-python] DONE. Bundled runtime size: {0} MB at {1}" -f [math]::Round($totalBytes / 1MB, 1), $OutDir)

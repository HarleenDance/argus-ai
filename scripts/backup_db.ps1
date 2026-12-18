# Argus AI PostgreSQL backup script (run from repo root: powershell -File scripts\backup_db.ps1)
# Exports a full pg_dump to backups\argus_YYYYMMDD-HHmmss.sql and prunes old copies.

param(
    [int]$Keep = 14
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

# Read DB settings from .env (fallback to docker-compose defaults)
$envFile = Join-Path $repoRoot '.env'
$pgUser = 'argus'
$pgDb = 'argus'
if (Test-Path $envFile) {
    foreach ($line in Get-Content $envFile) {
        if ($line -match '^POSTGRES_USER=(.+)$') { $pgUser = $Matches[1].Trim() }
        if ($line -match '^POSTGRES_DB=(.+)$') { $pgDb = $Matches[1].Trim() }
    }
}

$backupDir = Join-Path $repoRoot 'backups'
if (-not (Test-Path $backupDir)) {
    New-Item -ItemType Directory -Path $backupDir | Out-Null
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$outFile = Join-Path $backupDir "argus_$stamp.sql"

Write-Host "Backing up database '$pgDb' (user: $pgUser) -> $outFile"
# Use cmd redirection so the dump lands on disk as raw bytes (no BOM / re-encoding).
cmd /c "docker compose exec -T postgres pg_dump -U $pgUser -d $pgDb --no-owner --no-privileges > `"$outFile`""
if ($LASTEXITCODE -ne 0) {
    Write-Error "Backup failed: pg_dump exited with code $LASTEXITCODE. Is the postgres container running?"
    exit 1
}

if (-not (Test-Path $outFile) -or (Get-Item $outFile).Length -eq 0) {
    Write-Error 'Backup failed: output file is empty. Is the postgres container running?'
    exit 1
}
$sizeMb = [math]::Round((Get-Item $outFile).Length / 1MB, 2)
Write-Host "Backup OK: $sizeMb MB"

# Prune old backups beyond $Keep newest
$old = Get-ChildItem $backupDir -Filter 'argus_*.sql' |
    Sort-Object LastWriteTime -Descending |
    Select-Object -Skip $Keep
foreach ($file in $old) {
    Remove-Item $file.FullName
    Write-Host "Pruned old backup: $($file.Name)"
}

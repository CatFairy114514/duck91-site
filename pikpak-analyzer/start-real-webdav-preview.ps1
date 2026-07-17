$ErrorActionPreference = "Stop"

$projectRoot = $PSScriptRoot
$nodePath = Join-Path $env:USERPROFILE ".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
$vinextPath = Join-Path $projectRoot "node_modules\vinext\dist\cli.js"

if (-not (Test-Path -LiteralPath $nodePath)) {
  throw "Local runtime was not found."
}

if (-not (Test-Path -LiteralPath $vinextPath)) {
  throw "Project dependencies were not found."
}

Push-Location -LiteralPath $projectRoot
$backend = $null

try {
  & $nodePath $vinextPath build
  if ($LASTEXITCODE -ne 0) {
    throw "Local preview build failed."
  }

  $backendArgs = '"{0}" start --port 4177 --hostname 127.0.0.1' -f $vinextPath
  $backend = Start-Process -FilePath $nodePath -ArgumentList $backendArgs -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru
  Start-Sleep -Milliseconds 800

  Write-Host "Local scanner ready. Open http://localhost:4176/ and start a scan."
  & $nodePath $vinextPath dev --port 4176 --host 127.0.0.1
}
finally {
  if ($backend -and -not $backend.HasExited) {
    Stop-Process -Id $backend.Id -ErrorAction SilentlyContinue
  }
  Pop-Location
}

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
foreach ($commandName in @('node', 'java')) {
  if (-not (Get-Command $commandName -ErrorAction SilentlyContinue)) { throw "Missing $commandName. Install Node.js 22+ and Java 17+, then reopen PowerShell." }
}
$pythonTarget = Join-Path $projectRoot '.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $pythonTarget)) {
  $uvCommand = Get-Command uv -ErrorAction SilentlyContinue
  $pyCommand = Get-Command py -ErrorAction SilentlyContinue
  $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
  if ($uvCommand) {
    & $uvCommand.Source venv --python 3.12 (Join-Path $projectRoot '.venv')
  } elseif ($pyCommand) {
    & $pyCommand.Source -3.12 -m venv (Join-Path $projectRoot '.venv')
  } elseif ($pythonCommand) {
    & $pythonCommand.Source -c 'import sys; assert sys.version_info[:2] == (3,12), "Python 3.12 is required"'
    if ($LASTEXITCODE -ne 0) { throw 'Install Python 3.12 or uv and run this script again.' }
    & $pythonCommand.Source -m venv (Join-Path $projectRoot '.venv')
  } else { throw 'Install Python 3.12 (or uv), then run this script again.' }
  if ($LASTEXITCODE -ne 0) { throw 'Cannot create Python environment.' }
}
& $pythonTarget -c 'import sys; assert sys.version_info[:2] == (3,12), "Python 3.12 is required"'
if ($LASTEXITCODE -ne 0) { throw 'This package requires a Python 3.12 virtual environment.' }
$uvCommand = Get-Command uv -ErrorAction SilentlyContinue
if ($uvCommand) {
  & $uvCommand.Source pip install --python $pythonTarget -r (Join-Path $projectRoot 'worker/requirements.txt')
} else {
  & $pythonTarget -m ensurepip --upgrade
  if ($LASTEXITCODE -ne 0) { throw 'Cannot initialize pip.' }
  & $pythonTarget -m pip install -r (Join-Path $projectRoot 'worker/requirements.txt')
}
if ($LASTEXITCODE -ne 0) { throw 'Image engine dependency installation failed.' }
# R8 optional local face detector. The weights are bundled and never fetched at runtime.
$faceRequirements = Join-Path $projectRoot 'worker/requirements-face.txt'
if (Test-Path -LiteralPath $faceRequirements) {
  if ($uvCommand) {
    & $uvCommand.Source pip install --python $pythonTarget -r (Join-Path $projectRoot 'worker/requirements.txt') -r $faceRequirements
  } else {
    & $pythonTarget -m pip install -r (Join-Path $projectRoot 'worker/requirements.txt') -r $faceRequirements
  }
  if ($LASTEXITCODE -ne 0) { throw 'Local face detector dependency installation failed.' }
}
# R11 optional dense landmarks. Use the pinned, tested headless OpenCV already
# installed above; do not install the overlapping opencv-contrib-python wheel.
$landmarkRequirements = Join-Path $projectRoot 'worker/requirements-landmarks.txt'
if (Test-Path -LiteralPath $landmarkRequirements) {
  if ($uvCommand) {
    & $uvCommand.Source pip install --python $pythonTarget --no-deps -r $landmarkRequirements
  } else {
    & $pythonTarget -m pip install --no-deps -r $landmarkRequirements
  }
  if ($LASTEXITCODE -ne 0) { throw 'Fine face localization dependency installation failed.' }
}
& node (Join-Path $PSScriptRoot 'doctor.mjs') --runtime
if ($LASTEXITCODE -ne 0) { throw 'Runtime verification failed. Review the messages above.' }
Write-Output 'Runtime is ready. Run the Start launcher.'

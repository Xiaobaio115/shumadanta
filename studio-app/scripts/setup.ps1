param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
foreach ($required in @('frontend/package.json', 'frontend/package-lock.json', 'worker/requirements.txt', 'worker/requirements-dev.txt', 'worker/requirements-face.txt')) {
  if (-not (Test-Path -LiteralPath (Join-Path $projectRoot $required))) { throw "模块尚未交付：$required。请等待对应开发 Agent 完成后再安装完整工程。" }
}
$env:UV_CACHE_DIR = Join-Path $projectRoot '.runtime/uv-cache'
$env:UV_PYTHON_INSTALL_DIR = Join-Path $projectRoot '.runtime/python'
$uvCommand = Get-Command uv -ErrorAction SilentlyContinue
$uvExecutable = if ($uvCommand) { $uvCommand.Source } else { Join-Path $env:USERPROFILE 'miniconda3/Scripts/uv.exe' }
if (-not (Test-Path -LiteralPath $uvExecutable)) { throw '未找到 uv。请安装 uv 并加入 PATH；已有虚拟环境可按 README 分别安装依赖。' }
& $uvExecutable venv --python 3.12 --allow-existing (Join-Path $projectRoot '.venv')
if ($LASTEXITCODE -ne 0) { throw 'Python 环境创建失败' }
& $uvExecutable pip install --python (Join-Path $projectRoot '.venv/Scripts/python.exe') -r (Join-Path $projectRoot 'worker/requirements.txt') -r (Join-Path $projectRoot 'worker/requirements-dev.txt') -r (Join-Path $projectRoot 'worker/requirements-face.txt')
if ($LASTEXITCODE -ne 0) { throw 'Python 依赖安装失败' }
Push-Location (Join-Path $projectRoot 'frontend')
try { & npm.cmd ci; if ($LASTEXITCODE -ne 0) { throw '前端依赖安装失败' } } finally { Pop-Location }
& node (Join-Path $PSScriptRoot 'doctor.mjs')
if ($LASTEXITCODE -ne 0) { throw '环境检查失败' }
if (-not $SkipBuild) { & node (Join-Path $PSScriptRoot 'build.mjs'); if ($LASTEXITCODE -ne 0) { throw '构建失败' } }

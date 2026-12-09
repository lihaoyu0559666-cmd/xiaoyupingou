param([switch]$Lan)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

$localPython = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
if (Test-Path -LiteralPath $localPython) {
    $python = $localPython
} else {
    $python = (Get-Command python.exe -ErrorAction Stop).Source
}

& $python -c 'import sys; sys.exit(sys.version_info < (3, 10))'
if ($LASTEXITCODE -ne 0) { throw '需要 Python 3.10 或更新版本。' }

& $python -c 'import fastapi, uvicorn; from pydantic import BaseModel; assert hasattr(BaseModel, "model_validate")' 2>$null
if ($LASTEXITCODE -ne 0) {
    if (-not (Test-Path -LiteralPath $localPython)) {
        & $python -m venv .venv
        if ($LASTEXITCODE -ne 0) { throw '创建 Python 虚拟环境失败。' }
    }
    $python = $localPython
    & $python -m pip install -r requirements.txt
    if ($LASTEXITCODE -ne 0) { throw '安装依赖失败。' }
}

$serverArgs = @('server.py')
if ($Lan) { $serverArgs += '--lan' }
& $python @serverArgs
exit $LASTEXITCODE


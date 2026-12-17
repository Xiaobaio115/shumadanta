"""Isolated image children must not write bytecode or receive parent credentials."""
import json
import subprocess

import pytest

from studio_worker.process import ChildProcess, child_environment


@pytest.mark.parametrize("face_task", [False, True])
def test_child_and_nested_imports_leave_source_read_only(tmp_path, monkeypatch, face_task):
    monkeypatch.setenv("STUDIO_WORKER_TOKEN", "test-secret-do-not-inherit")
    monkeypatch.setenv("PYTHONPATH", "untrusted-parent-path")
    monkeypatch.setenv("PYTHONDONTWRITEBYTECODE", "0")
    env = child_environment(face_task)
    assert "STUDIO_WORKER_TOKEN" not in env
    assert "PYTHONPATH" not in env
    (tmp_path / "probe_data.py").write_text("value = '中文'\n", encoding="utf8")
    (tmp_path / "probe.py").write_text(
        "import sys,json,subprocess,probe_data\n"
        "child=subprocess.run([sys.executable,'-c',"
        "\"import probe_data;print(probe_data.value)\"],capture_output=True,text=True,encoding='utf8',"
        "check=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))\n"
        "print(json.dumps({'utf8':sys.flags.utf8_mode,'value':child.stdout.strip()}))\n",
        encoding="utf8",
    )
    command = ChildProcess.command(None)
    # Keep production interpreter flags and module launch; substitute a tiny fixture.
    command[-1] = "probe"
    result = subprocess.run(command, cwd=tmp_path, env=env, capture_output=True,
                            text=True, encoding="utf8", timeout=15, check=True,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    assert json.loads(result.stdout) == {"utf8": 1, "value": "中文"}
    assert not list(tmp_path.rglob("*.pyc"))
    assert not list(tmp_path.rglob("__pycache__"))

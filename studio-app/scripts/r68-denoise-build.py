"""Offline Windows x64 build using the already installed MinGW compiler."""
import os, subprocess, shutil
from pathlib import Path

root=Path(__file__).resolve().parents[1]
out=root/'verification/r68-denoise'
out.mkdir(exist_ok=True)
env=dict(os.environ,TMP='verification/r68-denoise',TEMP='verification/r68-denoise',TMPDIR='verification/r68-denoise')
gcc=shutil.which('gcc')
if not gcc:
    raise SystemExit('MinGW gcc required for the offline build')

def run(*args):
    subprocess.run([gcc,*args],cwd=root,check=True,env=env,creationflags=subprocess.CREATE_NO_WINDOW)

# Keep intermediate names relative. MinGW may misencode absolute Unicode paths.
obj='verification/r68-denoise/r68.o'
try:
    run('-O3','-std=c11','-Wall','-Wextra','-Werror','-mavx2','-ffp-contract=off',
        '-fno-math-errno','-pipe','-c','scripts/r68_denoise.c','-o',obj)
    run('-shared','-static-libgcc','-s','-Wl,--no-insert-timestamp',obj,'-o','verification/r68-denoise/r68.dll')
finally:
    (root/obj).unlink(missing_ok=True)

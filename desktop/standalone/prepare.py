"""Build the Windows embedded runtime from a pinned archive and a clean wheel directory."""

import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
URL = "https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip"
DIGEST = "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3"
if sys.platform != "win32" or sys.version_info[:2] != (3, 12) or sys.maxsize < 2**32:
    raise SystemExit("Use Python 3.12 x64 on Windows")
runtime = HERE / "runtime"
lock = HERE / "runtime-lock.txt"
stamp = hashlib.sha256(lock.read_text().encode()).hexdigest()
if runtime.exists():
    if (runtime / "runtime.lock").is_file() and (runtime / "runtime.lock").read_text() == stamp:
        raise SystemExit(0)
    raise SystemExit("Move aside desktop/standalone/runtime before rebuilding changed dependencies")
with tempfile.TemporaryDirectory(dir=HERE) as tmp:
    archive = Path(tmp) / "embed.zip"
    urllib.request.urlretrieve(URL, archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != DIGEST:
        raise SystemExit("Unexpected Python archive checksum")
    dest = Path(tmp) / "runtime"
    with zipfile.ZipFile(archive) as z:
        z.extractall(dest)
    (dest / "python312._pth").write_text(
        "python312.zip\n.\n..\\backend\nLib\\site-packages\nimport site\n", encoding="ascii"
    )
    subprocess.run([sys.executable, "-m", "pip", "install", "--no-compile", "--only-binary=:all:",
                    "--target", str(dest / "Lib/site-packages"), "-r", str(lock)], check=True)
    (dest / "runtime.lock").write_text(stamp)
    dest.rename(runtime)

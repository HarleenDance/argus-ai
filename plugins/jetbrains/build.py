"""Build a local installable plugin against an installed IntelliJ Platform SDK."""
import io
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parent
sdk = Path(sys.argv[1]).resolve()
out = root.parents[1] / "output/plugins/Argus-Team-JetBrains-0.1.0.zip"
out.parent.mkdir(exist_ok=True, parents=True)
javac = sdk / "jbr/bin/javac.exe"
with tempfile.TemporaryDirectory() as tmp:
    subprocess.run([str(javac) if javac.exists() else "javac", "-proc:none", "--release", "21", "-encoding", "UTF-8",
                    "-classpath", str(sdk / "lib/*"), "-d", tmp, str(root / "src/local/argus/TeamAction.java")], check=True)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as jar:
        jar.write(root / "resources/META-INF/plugin.xml", "META-INF/plugin.xml")
        for cls in sorted(Path(tmp).rglob("*.class")):
            jar.write(cls, cls.relative_to(tmp).as_posix())
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as package:
        package.writestr("ArgusTeam/lib/argus-team.jar", buf.getvalue())
print(out)

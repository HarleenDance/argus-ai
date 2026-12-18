"""Exercise both packaged Git readers against the same disposable index. Pass the IDE home."""
import io
import json
import os
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

plugins = Path(__file__).resolve().parent.parent / "output/plugins"
ide = Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)

    def run(*args):
        subprocess.run(args, check=True, cwd=root, timeout=40)

    run("git", "init", "-q")
    (root / "example.py").write_text("print('staged_change')\n", encoding="utf8")
    run("git", "add", "example.py")
    (root / "example.py").write_text("print('other_change')\n", encoding="utf8")
    with zipfile.ZipFile(plugins / "Argus-Team-0.1.0.vsix") as archive:
        ET.fromstring(archive.read("extension.vsixmanifest"))
        commands = json.loads(archive.read("extension/package.json"))["contributes"]["commands"]
        assert len(commands) == 4
        (root / "extension.js").write_bytes(archive.read("extension/extension.js"))
    mock = root / "node_modules/vscode"
    mock.mkdir(parents=True)
    (mock / "index.js").write_text("module.exports = {};", encoding="utf8")
    run("node", "-e", """
        const plugin = require('./extension');
        const assert = require('node:assert');
        assert.equal(plugin.origin('https://example.com/'), 'https://example.com');
        assert.throws(() => plugin.origin('file:///tmp/'));
        plugin.diff(process.cwd()).then(text => {
            assert(text.includes('staged_change') && !text.includes('other_change'));
            console.log('VSIX staged selection OK');
        });
    """)
    with zipfile.ZipFile(plugins / "Argus-Team-JetBrains-0.1.0.zip") as archive:
        jar = archive.read("ArgusTeam/lib/argus-team.jar")
        (root / "team.jar").write_bytes(jar)
    with zipfile.ZipFile(io.BytesIO(jar)) as archive:
        actions = ET.fromstring(archive.read("META-INF/plugin.xml")).findall(".//action")
        assert len(actions) == 4
        for action in actions:
            assert action.get("class").replace(".", "/") + ".class" in archive.namelist()
    (root / "Check.java").write_text("""
        package local.argus;
        public class Check {
            public static void main(String[] args) throws Exception {
                if (!TeamAction.origin("https://example.com/").equals("https://example.com")) throw new Error();
                String text = TeamAction.staged(".");
                if (!text.contains("staged_change") || text.contains("other_change")) throw new Error();
                System.out.println("JetBrains staged selection OK");
            }
        }
    """, encoding="utf8")
    cp = os.pathsep.join([".", "team.jar", str(ide / "lib/*")])
    tools = ide / "jbr/bin"
    suffix = ".exe" if os.name == "nt" else ""
    run(tools / ("javac" + suffix), "-proc:none", "-classpath", cp, "-d", ".", "Check.java")
    run(tools / ("java" + suffix), "-classpath", cp, "local.argus.Check")

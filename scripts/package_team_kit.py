"""Build the offline handover ZIP from an explicit set of non-business files."""

import hashlib
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
PDF = "Argus-AI-研发团队使用与推广手册.pdf"
PACKAGE = ROOT / "output" / "Argus-AI-团队交接包.zip"
FILES = {
    "桌面安装与项目导入.md": "docs/windows-install.md",
    "公开评测.html": "frontend/public/benchmark.html",
    "评测结果.json": "benchmarks/baseline.json",
    "验证中心.md": "docs/validation-lab.md",
    "guide-images/quality-lab.png": "docs/guide-images/quality-lab.png",
    "guide-images/quality-demo.png": "docs/guide-images/quality-demo.png",
    "质量工作台与修复验证.md": "docs/engineering.md",
    "guide-images/engineering.png": "docs/guide-images/engineering.png",
    "guide-images/replay.png": "docs/guide-images/replay.png",
    "示例/orders/routes.py": "examples/verification/orders/routes.py",
    "示例/orders/test_summary.py": "examples/verification/orders/test_summary.py",
    "consensus-flow.html": "docs/consensus-flow.html",
    "guide-images/review-audit.png": "docs/guide-images/review-audit.png",
    "跨模型复核与评测.md": "docs/verification.md",
    "guide-images/review-verification.png": "docs/guide-images/review-verification.png",
    "示例/changes.diff": "examples/verification/changes.diff",
    "示例/orders/summary.py": "examples/verification/orders/summary.py",
    "示例/orders/stats.py": "examples/verification/orders/stats.py",
    "请先阅读-团队交接单.md": "docs/team-handover.md",
    "团队接入与验收.md": "docs/team-integrations.md",
    "使用手册.html": "frontend/src/handbook/team-guide.html",
    PDF: f"output/pdf/{PDF}",
    "guide-images/team-qa.png": "docs/guide-images/team-qa.png",
    "guide-images/team-ops.png": "docs/guide-images/team-ops.png",
    "plugins/Argus-Team-0.1.0.vsix": "output/plugins/Argus-Team-0.1.0.vsix",
    "plugins/Argus-Team-JetBrains-0.1.0.zip": "output/plugins/Argus-Team-JetBrains-0.1.0.zip",
}


def collect():
    contents = {}
    for name, path in FILES.items():
        source = (ROOT / path).resolve(strict=True)
        if source != ROOT / path or not source.is_file():
            raise ValueError(f"Unexpected input path {path}")
        data = source.read_bytes()
        if name.endswith(".md"):
            text = data.decode("utf-8")
            text = text.replace("../frontend/src/handbook/team-guide.html", "使用手册.html")
            text = text.replace("../output/pdf/", "").replace("../output/plugins/", "plugins/")
            text = text.replace("](team-integrations.md)", "](团队接入与验收.md)")
            text = text.replace("[plugins](../plugins)", "源码仓库的 `plugins` 目录")
            data = text.encode("utf-8")
        if not data:
            raise ValueError(f"Empty input {path}")
        contents[name] = data

    for name, data in contents.items():
        if name.endswith(".md"):
            for link in re.findall(r"\]\(([^)]+)\)", data.decode("utf-8")):
                if link.startswith("https://"):
                    continue
                target, _, anchor = link.partition("#")
                if target not in contents or (anchor and f'id="{anchor}"'.encode() not in contents[target]):
                    raise ValueError(f"Broken local link {link} in {name}")
    return contents


def main():
    contents = collect()
    hashes = [f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in contents.items()]
    contents["SHA256SUMS.txt"] = "".join(hashes).encode("utf-8")
    with ZipFile(PACKAGE, "w", compression=ZIP_DEFLATED) as archive:
        for name, data in contents.items():
            archive.writestr(name, data)
    with ZipFile(PACKAGE) as archive:
        if archive.testzip() or any(archive.read(name) != data for name, data in contents.items()):
            raise ValueError("ZIP verification failed")
    print(f"Verified {len(contents)} entries in {PACKAGE.name}")


if __name__ == "__main__":
    main()

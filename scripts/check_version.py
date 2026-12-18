"""Check the release number without loading private settings or importing the app."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(path):
    return (ROOT / path).read_text(encoding="utf-8")


def value(path, pattern):
    match = re.search(pattern, read(path), re.MULTILINE)
    if not match:
        raise SystemExit(f"Version missing in {path}")
    return match.group(1)


def main():
    versions = {
        ".env.example": value(".env.example", r"^APP_VERSION=(\S+)"),
        "API": value("backend/app/core/config.py", r'APP_VERSION: str = "([^"]+)"'),
        "Python": value("backend/pyproject.toml", r'^version = "([^"]+)"'),
        "UI": value("frontend/src/data/changelogData.ts", r"CURRENT_VERSION = 'v([^']+)'"),
        "in-app notes": value("frontend/src/data/changelogData.ts", r"^\s+version: 'v([^']+)'"),
        "CHANGELOG": value("CHANGELOG.md", r"^## v(\d+\.\d+\.\d+)"),
    }
    for package in ("frontend", "desktop"):
        versions[package] = json.loads(read(package + "/package.json"))["version"]
        lock = json.loads(read(package + "/package-lock.json"))
        versions[package + " lock"] = lock["version"]
        versions[package + " lock root"] = lock["packages"][""]["version"]
    if len(set(versions.values())) != 1:
        raise SystemExit("Release numbers differ:\n" + json.dumps(versions, indent=2))
    print("Argus AI v" + versions["UI"])


if __name__ == "__main__":
    main()

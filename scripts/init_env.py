"""Initialize one local Argus instance without overwriting any existing settings."""
import secrets
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    template = (ROOT / ".env.example").read_text(encoding="utf-8")
    password = secrets.token_hex(24)
    values = {
        "JWT_SECRET": secrets.token_urlsafe(48),
        "GITHUB_WEBHOOK_SECRET": secrets.token_urlsafe(32),
        "POSTGRES_PASSWORD": password,
        "DATABASE_URL": f"postgresql+asyncpg://argus:{password}@postgres:5432/argus",
    }
    lines = []
    for line in template.splitlines():
        key = line.partition("=")[0]
        lines.append(f"{key}={values.pop(key)}" if key in values else line)
    if values:
        raise SystemExit("Missing fields in .env.example: " + ", ".join(values))
    try:
        with (ROOT / ".env").open("x", encoding="utf-8", newline="\n") as target:
            target.write("\n".join(lines) + "\n")
    except FileExistsError:
        raise SystemExit("Existing .env left unchanged. Check it before upgrading.") from None
    print("Created .env with unique local secrets. Keep a secure backup.")


if __name__ == "__main__":
    main()

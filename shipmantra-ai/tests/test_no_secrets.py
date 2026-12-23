"""Fail the build if anything that looks like a real secret is committed.

A cheap safety net. In CI (step 17) a dedicated scanner (gitleaks) runs too.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKIP_DIRS = {".venv", ".git", "__pycache__", ".pytest_cache", "node_modules"}
PATTERNS = {
    "AWS access key id": re.compile(r"\b(AKIA|ASIA)[0-9A-Z]{16}\b"),
    "AWS secret key assignment": re.compile(r"aws_secret_access_key\s*[=:]\s*['\"]?[A-Za-z0-9/+]{40}"),
    "private key": re.compile(r"-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----"),
}


def test_no_secrets_in_repository():
    found = []
    for path in ROOT.rglob("*"):
        if path.is_dir() or SKIP_DIRS & set(path.parts) or path.name == ".env" or path.suffix in {".db", ".zip"}:
            continue
        try:
            text = path.read_text(errors="ignore")
        except OSError:
            continue
        for name, pattern in PATTERNS.items():
            if pattern.search(text):
                found.append(f"{path.relative_to(ROOT)}: {name}")
    assert not found, "Possible secrets committed:\n" + "\n".join(found)

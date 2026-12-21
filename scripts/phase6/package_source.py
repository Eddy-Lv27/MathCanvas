"""Build a small Windows source ZIP without models, user data or installed dependencies."""

import json
from pathlib import Path
import zipfile

from scripts.phase0.assets import ROOT


def source_files():
    for name in (
        ".gitignore", "README.md", "Start-MathCanvas.cmd",
        "desktop/electron-builder.yml", "desktop/main.cjs", "desktop/package.json",
        "desktop/package-lock.json", "frontend/index.html", "frontend/package.json",
        "frontend/package-lock.json", "frontend/playwright.config.ts", "frontend/tsconfig.json",
        "frontend/vite.config.ts",
    ):
        yield ROOT / name
    for folder in ("backend", "docs", "scripts", "tests", "frontend/scripts", "frontend/src", "frontend/tests"):
        for path in sorted((ROOT / folder).rglob("*")):
            if path.is_file() and path.suffix in {".py", ".txt", ".md", ".ps1", ".ts", ".tsx", ".css", ".mjs"}:
                yield path


def main():
    version = json.loads((ROOT / "desktop/package.json").read_text(encoding="utf-8"))["version"]
    target = ROOT / "release" / f"MathCanvas-Source-{version}.zip"
    target.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as package:
        for file in source_files():
            relative = file.relative_to(ROOT)
            if not file.resolve().is_relative_to(ROOT) or "node_modules" in relative.parts:
                raise ValueError(f"Unexpected source file: {file}")
            package.write(file, Path("MathCanvas") / relative)
    print(target)


if __name__ == "__main__":
    main()

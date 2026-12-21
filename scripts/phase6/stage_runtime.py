"""Copy the locked local Python environments and verified model files for Windows packaging."""

import argparse
from pathlib import Path
import shutil
import sys
import tempfile

from backend.recognition.catalog import MODEL_FILES
from scripts.phase0.assets import ASSETS, ROOT, verify_or_download


def stage():
    for group in ("unimernet", "pp-ocrv5-mobile"):
        for relative, url, checksum in ASSETS[group]:
            verify_or_download(ROOT / relative, url, checksum, "verify")
    base = Path(sys.base_prefix)
    for path in (base / "python.exe", base / "Lib" / "encodings"):
        if not path.exists():
            raise RuntimeError(f"Cannot locate the locked CPython runtime: {path}")
    output = ROOT / ".benchmark" / "phase6"
    output.mkdir(parents=True, exist_ok=True)
    runtime = Path(tempfile.mkdtemp(prefix="runtime-", dir=output))
    ignores = shutil.ignore_patterns("__pycache__", "*.pyc", "*.pdb", "*.lib", "*.whl")
    shutil.copytree(base, runtime / "py", ignore=ignores)
    for source, destination in ((".venv-phase2", "api"), (".venv-paddle", "paddle")):
        shutil.copytree(ROOT / source / "Lib" / "site-packages", runtime / destination, ignore=ignores)
    shutil.copytree(ROOT / "backend", runtime / "backend", ignore=ignores)
    for model in ("unimernet", "pp-ocrv5-mobile"):
        (runtime / "models" / model).mkdir(parents=True)
        for name in MODEL_FILES:
            shutil.copy2(ROOT / "models" / model / name, runtime / "models" / model / name)
    return runtime


if __name__ == "__main__":
    argparse.ArgumentParser(description=__doc__).parse_args()
    print(stage())

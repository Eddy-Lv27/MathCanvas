"""First-run setup for the Windows source distribution. Standard library only."""

import os
from pathlib import Path
import shutil
import subprocess
import sys

from scripts.phase0.assets import ASSETS, ROOT, sha256


def ensure_file(path, url, expected):
    if path.is_file() and sha256(path) == expected:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    # A completed download may have been interrupted just before the atomic rename.
    if part.is_file() and sha256(part) == expected:
        part.replace(path)
        return
    print(f"下载 {path.parent.name}/{path.name}", flush=True)
    for attempt in range(2):
        resume = part.exists() and part.stat().st_size > 0
        cmd = ["curl.exe", "--disable", "--proto", "=https", "--proto-redir", "=https",
               "--location", "--fail", "--retry", "2", "--connect-timeout", "20",
               "--speed-limit", "1024", "--speed-time", "90", "--progress-bar"]
        if resume:
            cmd.extend(["--continue-at", "-"])
        result = subprocess.run([*cmd, "--output", str(part), "--write-out", "%{http_code}", url],
                                stdout=subprocess.PIPE)
        if result.returncode:
            if resume and attempt == 0 and (result.returncode in (33, 36) or result.stdout == b"416"):
                # A server can reject a range request, including a stale partial.
                part.unlink(missing_ok=True)
                continue
            raise RuntimeError(f"下载失败（curl {result.returncode}）。请检查网络后重新启动。\n{url}")
        if sha256(part) == expected:
            part.replace(path)
            return
        part.unlink()
        if not resume:
            break
    raise RuntimeError(f"SHA-256 校验失败，未安装 {path.name}。请重试或手动下载。\n{url}")


def ensure_models():
    print("检查 UniMERNet 和中文指令模型，首次下载约 1.66 GB。", flush=True)
    for key in ("unimernet", "pp-ocrv5-mobile"):
        for relative, url, expected in ASSETS[key]:
            ensure_file(ROOT / relative, url, expected)
        print(f"{key} 已通过 SHA-256 校验。", flush=True)


API_PYTHON = ROOT / ".venv-phase2/Scripts/python.exe"
GPU_PYTHON = ROOT / ".venv-paddle/Scripts/python.exe"


def get_uv():
    local = ROOT / ".venv-tools/Scripts/uv.exe"
    if local.is_file():
        return local
    installed = shutil.which("uv.exe")
    if installed:
        return installed
    print("正在为源码版安装项目专用的 uv 依赖管理工具。")
    tools = local.parents[1]
    python = local.with_name("python.exe")
    if not python.is_file():
        subprocess.run([sys.executable, "-m", "venv", tools], check=True)
    subprocess.run([python, "-m", "pip", "install", "--index-url", "https://pypi.org/simple",
                    "--only-binary=:all:", "uv==0.8.22"], check=True)
    return local


def ensure_dependencies():
    if not shutil.which("node.exe"):
        raise RuntimeError("请先安装 Node.js 24（含 npm）。")
    envs = [(API_PYTHON, "backend/requirements.lock.txt", "fastapi")]
    if not os.environ.get("MATHCANVAS_GPU_PYTHON"):
        envs.append((GPU_PYTHON, "scripts/phase0/locks/paddle.txt", "paddlex"))
    for python, lock, package in envs:
        folder = python.parents[1]
        pending = folder / ".mathcanvas-installing"
        if (not pending.exists() and python.is_file()
                and (folder / "Lib/site-packages" / package).is_dir()):
            continue
        print(f"准备 {folder.name} 依赖，GPU 运行库较大，请保持网络连接。")
        uv = get_uv()
        if not python.is_file():
            interpreter = sys.executable if sys.version_info[:2] == (3, 11) else "3.11"
            subprocess.run([uv, "venv", "--python", interpreter, folder], check=True)
        pending.touch()
        subprocess.run([uv, "pip", "install", "--python", python, "--default-index",
                        "https://pypi.org/simple", "-r", ROOT / lock],
                       check=True, env={**os.environ, "UV_HTTP_TIMEOUT": "300"})
        pending.unlink()
    frontend = ROOT / "frontend"
    marker = ROOT / ".run/npm-installing"
    if marker.exists() or not (frontend / "node_modules/vite/bin/vite.js").is_file():
        npm = shutil.which("npm.cmd")
        if not npm:
            raise RuntimeError("未找到 npm，请安装 Node.js 24。")
        marker.touch()
        subprocess.run([npm, "ci", "--no-audit", "--no-fund"], cwd=frontend, check=True)
        marker.unlink()

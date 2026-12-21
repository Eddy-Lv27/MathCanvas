"""Start and supervise the installed Windows MathCanvas workspace."""

import argparse
from http.client import HTTPConnection, HTTPException
import json
import msvcrt
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time

from scripts.source_setup import API_PYTHON, ensure_dependencies, ensure_models
from backend.windows_job import bind_to_launcher


ROOT = Path(__file__).resolve().parents[1]
RUN_DIR = ROOT / ".run"
FRONTEND = ROOT / "frontend"
HOST = "127.0.0.1"
BACKEND_PORT = 8000
FRONTEND_PORT = 5173
URL = f"http://{HOST}:{FRONTEND_PORT}/"
HEALTH = "/api/v1/health"
STARTUP_SECONDS = 165


class StartupError(Exception):
    pass


def acquire_startup_lock(lock):
    deadline = time.monotonic() + STARTUP_SECONDS
    while True:
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            return
        except OSError:
            if time.monotonic() >= deadline:
                raise StartupError("另一启动窗口仍在准备服务，请查看其状态。") from None
            time.sleep(0.25)


def local_get(port, path):
    connection = HTTPConnection(HOST, port, timeout=1)
    try:
        connection.request("GET", path)
        response = connection.getresponse()
        return response.read(16_384) if response.status == 200 else b""
    except (OSError, HTTPException):
        return b""
    finally:
        connection.close()


def backend_health(port=BACKEND_PORT):
    try:
        health = json.loads(local_get(port, HEALTH))
    except ValueError:
        return None
    if (not isinstance(health, dict) or not isinstance(health.get("engine"), dict)
            or health.get("status") not in ("ready", "loading", "degraded")):
        return None
    models = health.get("models")
    if (not isinstance(models, list) or not models or not isinstance(models[0], dict)
            or models[0].get("name") != "UniMERNet" or models[0].get("device") != "gpu:0"):
        return None
    return health


def frontend_ready():
    page = local_get(FRONTEND_PORT, "/")
    return b"<title>MathCanvas" in page and b'"/src/main.tsx"' in page


def use_existing(port, probe):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as connection:
        connection.settimeout(0.5)
        if connection.connect_ex((HOST, port)) != 0:
            return False
    if not probe():
        raise StartupError(f"端口 {port} 已被其他服务占用。请释放该端口后重试。")
    print(f"沿用端口 {port} 上的 MathCanvas 服务。")
    return True


def backend_command():
    gpu_python = Path(os.environ.get("MATHCANVAS_GPU_PYTHON", ROOT / ".venv-paddle" / "Scripts" / "python.exe"))
    if not (ROOT / gpu_python).is_file():
        raise StartupError("缺少 UniMERNet GPU 的 Python 环境。请按 README.md 配置。")
    return [str(API_PYTHON), "-X", "utf8", "-u", "-m", "backend"]


def frontend_command():
    node = shutil.which("node.exe")
    if not node:
        raise StartupError("未找到 Node.js。请安装 Node.js 24 后重试。")
    vite = FRONTEND / "node_modules" / "vite" / "bin" / "vite.js"
    if not vite.is_file():
        raise StartupError("缺少前端依赖。请先运行 npm --prefix frontend ci。")
    return [node, str(vite)]


def spawn(command, cwd, log):
    with log.open("wb") as output:
        return subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL, stdout=output,
                                stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)


def check_processes(processes):
    for name, process in processes.items():
        code = process.poll()
        if code is not None:
            raise StartupError(f"{name} 已退出（退出码 {code}）。请查看 .run/{name}.log。")


def wait_ready(processes):
    deadline = time.monotonic() + STARTUP_SECONDS
    while time.monotonic() < deadline:
        check_processes(processes)
        health = backend_health()
        if health and health["status"] == "degraded":
            raise StartupError("GPU 模型或数学引擎启动失败。请查看后端控制台或 .run/backend.log。")
        if health and health["status"] == "ready" and frontend_ready():
            proxy = backend_health(FRONTEND_PORT)
            if proxy and proxy["status"] == "ready":
                commands = proxy.get("commands", {})
                if commands.get("state") == "loading":
                    time.sleep(0.25)
                    continue
                if commands.get("state") == "unavailable":
                    print("手写指令模型未就绪。选区求解和绘图可用，指令模型安装见 README.md。")
                return
        time.sleep(0.25)
    raise StartupError("等待画布和本地 GPU 服务就绪超时。请查看 .run 下的启动日志。")


def open_browser(managed):
    try:
        if managed:
            # Open the default browser through a process outside the application's job.
            subprocess.run([sys.executable, "-c", "import os, sys; os.startfile(sys.argv[1])", URL],
                           creationflags=subprocess.CREATE_BREAKAWAY_FROM_JOB | subprocess.CREATE_NO_WINDOW,
                           check=True, timeout=8, capture_output=True)
        else:
            os.startfile(URL)
    except (OSError, subprocess.SubprocessError):
        print(f"无法自动打开浏览器。请手动访问 {URL}")


def start(no_browser, models_only=False, prepare_only=False):
    RUN_DIR.mkdir(exist_ok=True)
    processes = {}
    with (RUN_DIR / "startup.lock").open("a+b") as lock:
        acquire_startup_lock(lock)
        if models_only:
            ensure_models()
            return
        if prepare_only:
            ensure_dependencies()
            ensure_models()
            return
        commands = []
        backend_running = use_existing(BACKEND_PORT, backend_health)
        frontend_running = use_existing(FRONTEND_PORT, frontend_ready)
        if not (backend_running and frontend_running):
            ensure_dependencies()
        if not backend_running:
            ensure_models()
            commands.append(("backend", backend_command(), ROOT))
        if not frontend_running:
            commands.append(("frontend", frontend_command(), FRONTEND))
        if commands:
            bind_to_launcher()
            for name, command, cwd in commands:
                processes[name] = spawn(command, cwd, RUN_DIR / f"{name}.log")
        print("正在等待画布和 UniMERNet GPU 就绪，首次预热可能需要几十秒。")
        wait_ready(processes)
    print(f"MathCanvas 已就绪  {URL}")
    if not no_browser:
        open_browser(bool(processes))
    if processes:
        print("保持此窗口打开。关闭窗口即可停止本次启动的服务。")
        while True:
            check_processes(processes)
            time.sleep(1)


def main():
    parser = argparse.ArgumentParser(description="启动本地 MathCanvas")
    parser.add_argument("--no-browser", action="store_true", help="启动服务但不自动打开浏览器")
    setup = parser.add_mutually_exclusive_group()
    setup.add_argument("--models-only", action="store_true", help="仅下载或校验两个必需模型")
    setup.add_argument("--prepare-only", action="store_true", help="准备依赖和模型后退出")
    args = parser.parse_args()
    try:
        if sys.version_info < (3, 11):
            raise StartupError("请安装 Python 3.11 或更高版本。")
        start(args.no_browser, args.models_only, args.prepare_only)
    except KeyboardInterrupt:
        print("正在退出 MathCanvas 启动器。")
    except (StartupError, RuntimeError, OSError, subprocess.CalledProcessError) as error:
        print(f"启动失败  {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

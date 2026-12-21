"""One in-flight request per resident worker, with a killable wall-clock deadline."""

from dataclasses import dataclass
import json
import logging
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
from threading import Event, Lock, Thread
from time import monotonic

from .parser import MathError

ROOT = Path(__file__).resolve().parents[1]
BOOT_TIMEOUT = 60
logger = logging.getLogger(__name__)


@dataclass
class Session:
    process: subprocess.Popen
    replies: Queue
    started: float


def read_replies(session: Session):
    try:
        for line in session.process.stdout:
            session.replies.put(json.loads(line))
    except (OSError, ValueError):
        pass
    finally:
        session.replies.put({"exited": True})


def send_request(session: Session, message: str):
    try:
        session.process.stdin.write(message + "\n")
        session.process.stdin.flush()
    except (OSError, ValueError):
        session.replies.put({"exited": True})


class Worker:
    def __init__(self, kind: str, python: Path, boot_timeout: float = BOOT_TIMEOUT):
        self.kind = kind
        self.python = python
        self.boot_timeout = boot_timeout
        self.lock = Lock()
        self.session: Session | None = None
        self.state = "loading"
        self.metadata: dict = {}

    def start(self):
        environment = os.environ.copy()
        environment.pop("MATHCANVAS_DESKTOP_TOKEN", None)
        libraries = environment.get("MATHCANVAS_PADDLE_PACKAGES")
        if self.kind != "math" and libraries:
            environment["PYTHONPATH"] = os.pathsep.join((libraries, str(ROOT)))
        try:
            process = subprocess.Popen(
                [str(self.python), "-m", "backend.worker_main", self.kind], cwd=ROOT,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8", env=environment,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError:
            self.state = "unavailable"
            return
        self.session = Session(process, Queue(), monotonic())
        self.state = "loading"
        self.metadata = {}
        Thread(target=read_replies, args=(self.session,), daemon=True).start()

    def stop(self):
        if self.session:
            process = self.session.process
            self.session = None
            if process.poll() is None:
                process.kill()
            process.wait()
            process.stdin.close()
            process.stdout.close()

    def refresh(self, wait=0):
        session = self.session
        if session and self.state == "ready" and session.process.poll() is not None:
            self.stop()
            self.start()
            session = self.session
        if not session or self.state != "loading":
            return
        try:
            reply = session.replies.get(timeout=wait)
        except Empty:
            if monotonic() - session.started > self.boot_timeout:
                logger.warning("%s worker startup exceeded %.0f seconds", self.kind, self.boot_timeout)
                self.stop()
                self.state = "unavailable"
            return
        if "ready" in reply:
            self.state = "ready"
            self.metadata = reply["ready"]
        else:
            self.stop()
            self.state = "unavailable"

    def status(self):
        if self.lock.acquire(blocking=False):
            try:
                self.refresh()
            finally:
                self.lock.release()
        return {"state": self.state, **self.metadata}

    def call(self, payload, deadline: float, cancelled: Event | None = None):
        message = json.dumps(payload, allow_nan=False)
        if cancelled is not None:
            while True:
                if cancelled.is_set():
                    raise MathError("CANCELLED", "任务已取消。")
                remaining = deadline - monotonic()
                if remaining <= 0:
                    raise MathError("TIMEOUT", "等待计算时已超过响应预算。")
                if self.lock.acquire(timeout=min(0.05, remaining)):
                    break
        elif not self.lock.acquire(blocking=False):
            raise MathError("BUSY", "本地工作进程正在处理另一条请求，请稍后重试。")
        try:
            # A first text request may arrive before the lightweight math worker has initialized.
            wait = max(0, deadline - monotonic()) if self.kind == "math" else 0
            self.refresh(wait)
            session = self.session
            if self.state != "ready" or not session:
                if self.state == "loading" and monotonic() >= deadline:
                    raise MathError("TIMEOUT", "计算工作进程仍在启动，请重试。")
                code = "UNAVAILABLE" if self.kind == "math" else "MODEL_UNAVAILABLE"
                detail = "正在预热，请稍后重试。" if self.state == "loading" else "未就绪，请检查本地运行日志。"
                name = {"gpu": "UniMERNet GPU ", "command": "中文指令识别 ", "math": "计算工作进程"}[self.kind]
                raise MathError(code, name + detail)
            if cancelled is not None and cancelled.is_set():
                raise MathError("CANCELLED", "任务已取消。")
            if monotonic() >= deadline:
                raise MathError("TIMEOUT", "本次任务已超过响应预算。")
            Thread(target=send_request, args=(session, message), daemon=True).start()
            try:
                reply = session.replies.get(timeout=max(0, deadline - monotonic()))
            except Empty:
                self.stop()
                self.start()
                raise MathError("TIMEOUT", "本次任务超时，工作进程已重启。") from None
            if cancelled is not None and cancelled.is_set() and ("value" in reply or "error" in reply):
                raise MathError("CANCELLED", "任务已取消。")
            if "error" in reply:
                error = reply["error"]
                raise MathError(error["code"], error["message"])
            if "value" in reply:
                if monotonic() >= deadline:
                    raise MathError("TIMEOUT", "本次任务已超过响应预算。")
                return reply["value"]
            self.stop()
            self.start()
            raise MathError("UNAVAILABLE", "本地工作进程异常退出，正在重启。")
        finally:
            self.lock.release()

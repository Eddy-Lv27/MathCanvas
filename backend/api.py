"""Loopback HTTP entry points for ink and corrected text calculation."""

from contextlib import asynccontextmanager, contextmanager
from hmac import compare_digest
from pathlib import Path
import os
import sys
from threading import Event, Lock
from time import monotonic

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import JSONResponse
from starlette.staticfiles import StaticFiles

from .parser import MAX_TEXT, MathError
from .schemas import Identifier, InkTask, TextTask
from .workers import BOOT_TIMEOUT, ROOT, Worker

VERSION = "0.6.3"
DESKTOP_PORT = 47831
DESKTOP_MODEL_BOOT_TIMEOUT = 150
MAX_BODY = 1_048_576
ORIGINS = {f"http://{host}:{port}" for host in ("127.0.0.1", "localhost") for port in (4173, 5173, 8000)}

ERROR_STATUS = {
    "INVALID": 422, "UNSUPPORTED": 422, "UNDEFINED": 422, "LIMIT": 422, "UNCERTAIN": 422,
    "BUSY": 503, "UNAVAILABLE": 503, "MODEL_UNAVAILABLE": 503, "TIMEOUT": 504, "INTERNAL": 500,
    "CANCELLED": 409, "NOT_COMMAND": 422, "AMBIGUOUS": 422,
}


class LocalRequests:
    def __init__(self, app, desktop_token=None):
        self.app = app
        self.token = desktop_token.encode("ascii") if desktop_token else None

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = dict(scope["headers"])
        if self.token and not compare_digest(headers.get(b"x-mathcanvas-token", b""), self.token):
            await self.reject(scope, receive, send, 403, "仅接受本次启动的 MathCanvas 桌面窗口。")
            return
        if scope["method"] not in ("POST", "DELETE"):
            await self.app(scope, receive, send)
            return
        origin = headers.get(b"origin")
        origins = {f"http://127.0.0.1:{DESKTOP_PORT}"} if self.token else ORIGINS
        if origin is not None and origin.decode("latin-1") not in origins:
            await self.reject(scope, receive, send, 403, "仅接受本地草稿画布发出的请求。")
            return
        if scope["method"] == "DELETE":
            await self.app(scope, receive, send)
            return
        if headers.get(b"content-type", b"").split(b";", 1)[0].strip().lower() != b"application/json":
            await self.reject(scope, receive, send, 415, "请求内容必须为 JSON。")
            return
        length = headers.get(b"content-length", b"0")
        if not length.isdigit() or len(length) > 8 or int(length) > MAX_BODY:
            await self.reject(scope, receive, send, 413, "请求体超出大小限制。")
            return
        body = bytearray()
        while True:
            event = await receive()
            if event["type"] == "http.disconnect":
                return
            chunk = event.get("body", b"")
            if len(body) + len(chunk) > MAX_BODY:
                await self.reject(scope, receive, send, 413, "请求体超出大小限制。")
                return
            body.extend(chunk)
            if not event.get("more_body"):
                break

        async def read_body():
            nonlocal body
            if body is None:
                return await receive()
            result = bytes(body)
            body = None
            return {"type": "http.request", "body": result, "more_body": False}

        await self.app(scope, read_body, send)

    @staticmethod
    async def reject(scope, receive, send, status, message):
        code = "LIMIT" if status == 413 else "INVALID"
        await JSONResponse({"status": "failed", "error": {"code": code, "message": message}}, status)(scope, receive, send)


def failure(error: MathError, **fields):
    return JSONResponse(
        {**fields, "status": "failed", "error": {"code": error.code, "message": str(error)}},
        status_code=ERROR_STATUS.get(error.code, 500),
    )


def stroke_payload(stroke):
    return {"points": [point.model_dump() for point in stroke.points], "width": stroke.width}


def ink_rows(task: InkTask):
    strokes = {stroke.id: stroke_payload(stroke) for stroke in task.strokes}
    if task.rows is None:
        return [list(strokes.values())]
    return [[strokes[stroke_id] for stroke_id in row] for row in task.rows]


def create_app(renderer: Path | None = None, desktop_token: str | None = None):
    default_gpu = ROOT / ".venv-paddle" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    paddle_python = Path(os.environ.get("MATHCANVAS_GPU_PYTHON", str(default_gpu))).resolve()
    model_boot_timeout = DESKTOP_MODEL_BOOT_TIMEOUT if desktop_token else BOOT_TIMEOUT
    gpu = Worker("gpu", paddle_python, boot_timeout=model_boot_timeout)
    command = Worker("command", paddle_python, boot_timeout=model_boot_timeout)
    math = Worker("math", Path(sys.executable))
    tasks: dict[str, Event] = {}
    tasks_lock = Lock()

    @contextmanager
    def track(task_id):
        if task_id is None:
            yield None
            return
        event = Event()
        with tasks_lock:
            if task_id in tasks:
                raise MathError("INVALID", "任务编号正在使用。")
            tasks[task_id] = event
        try:
            yield event
        finally:
            with tasks_lock:
                del tasks[task_id]

    @asynccontextmanager
    async def lifespan(_app):
        math.start()
        gpu.start()
        command.start()
        try:
            yield
        finally:
            command.stop()
            gpu.stop()
            math.stop()

    app = FastAPI(title="MathCanvas", version=VERSION, lifespan=lifespan, docs_url=None, redoc_url=None)
    app.add_middleware(LocalRequests, desktop_token=desktop_token)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"], www_redirect=False)

    @app.exception_handler(RequestValidationError)
    async def invalid_payload(_request, _error):
        return failure(MathError("INVALID", "请求字段或笔迹数据无效，或超出输入限制。"))

    @app.get("/health")
    @app.get("/api/v1/health")
    def health():
        model = {"name": "UniMERNet", "device": "gpu:0", **gpu.status()}
        engine = math.status()
        commands = {"name": "PP-OCRv5_mobile_rec", "device": "cpu", **command.status()}
        status = "ready" if model["state"] == engine["state"] == "ready" else (
            "loading" if "loading" in (model["state"], engine["state"]) else "degraded"
        )
        return {"status": status, "models": [model], "commands": commands, "engine": engine, "version": VERSION}

    @app.post("/api/v1/solve-text")
    def solve_text(task: TextTask):
        fields = task.task.model_dump() if task.task else {}
        try:
            with track(fields.get("taskId")) as cancelled:
                response = math.call({"latex": task.latex, "action": task.action},
                                     monotonic() + task.deadlineMs / 1000, cancelled)
            return {**fields, "status": "completed", "result": response["result"],
                    "timingsMs": {"parseCompute": response["parseCompute"]}}
        except MathError as error:
            return failure(error, **fields)

    @app.delete("/api/v1/tasks/{task_id}")
    def cancel_task(task_id: Identifier):
        with tasks_lock:
            task = tasks.get(task_id)
            if task is not None:
                task.set()
        return {"cancelled": task is not None}

    @app.post("/api/v1/tasks")
    def solve_ink(task: InkTask):
        start = monotonic()
        deadline = start + task.deadlineMs / 1000
        fields = task.model_dump(include={"taskId", "pageId", "regionId", "revision"})
        timings = {}
        try:
            with track(task.taskId) as cancelled:
                action = task.action
                if action == "command":
                    cue = command.call([stroke_payload(stroke) for stroke in task.commandStrokes], deadline, cancelled)
                    timings["commandRecognize"] = cue["durationMs"]
                    action = cue["action"]
                    if action is None:
                        raise MathError("NOT_COMMAND", "未确认手写「解」或「图」。")
                    fields["command"] = cue
                    if not task.strokes:
                        raise MathError("AMBIGUOUS", "无法唯一确定对应算式，请套索选中算式后再求解或绘图。")
                    if action == "plot" and task.rows is not None:
                        raise MathError("UNSUPPORTED", "请选择一行函数定义绘图。")
                transcripts = []
                warnings = []
                for row in ink_rows(task):
                    response = gpu.call(row, deadline, cancelled)
                    recognized = response["recognized"]
                    transcripts.append(recognized["latex"].strip())
                    warnings.extend(recognized.get("warnings", []))
                    for stage in ("preprocess", "recognize"):
                        timings[stage] = round(timings.get(stage, 0) + response[stage], 3)
                    latex = "\n".join(transcripts)
                    fields["recognized"] = {**recognized, "latex": latex[:MAX_TEXT], "warnings": warnings.copy()}
                if not all(transcripts):
                    raise MathError("UNCERTAIN", "未识别到完整的手写公式，请核对每行算式。")
                payload = {"latex": latex, "action": action, "ink": True, "requireEquals": bool(task.trigger)}
                response = math.call(payload, deadline, cancelled)
            timings["parseCompute"] = response["parseCompute"]
            if "correction" in response:
                fields["recognized"]["correction"] = response["correction"]
            if "mathError" in response:
                error = response["mathError"]
                raise MathError(error["code"], error["message"])
            timings["total"] = round((monotonic() - start) * 1000, 3)
            if response["result"] is None:
                return {**fields, "status": "ignored", "timingsMs": timings}
            return {**fields, "status": "completed", "result": response["result"], "timingsMs": timings}
        except MathError as error:
            if error.code == "INTERNAL" and "recognized" not in fields:
                error = MathError("MODEL_UNAVAILABLE", "本地识别进程未能完成识别，请检查运行日志。")
            timings["total"] = round((monotonic() - start) * 1000, 3)
            return failure(error, **fields, timingsMs=timings)

    if renderer is not None:
        app.mount("/", StaticFiles(directory=renderer, html=True), name="desktop")
    return app

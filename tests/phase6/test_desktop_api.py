import os
from pathlib import Path
from queue import Queue
import tempfile
import unittest
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

from backend.api import DESKTOP_MODEL_BOOT_TIMEOUT, DESKTOP_PORT, create_app
from backend.workers import Session, Worker


class DesktopApiTests(unittest.TestCase):
    def test_desktop_model_can_finish_loading_after_the_development_startup_limit(self):
        with patch("backend.api.Worker", wraps=Worker) as worker_factory:
            create_app(desktop_token="test-token")
        settings = {call.args[0]: call.kwargs.get("boot_timeout") for call in worker_factory.call_args_list}
        self.assertEqual(settings["gpu"], DESKTOP_MODEL_BOOT_TIMEOUT)
        self.assertEqual(settings["command"], DESKTOP_MODEL_BOOT_TIMEOUT)

        worker = Worker("gpu", Path("test-python.exe"), boot_timeout=settings["gpu"])
        replies = Queue()
        worker.session = Session(Mock(), replies, started=0)
        with patch("backend.workers.monotonic", return_value=75):
            worker.refresh()
            self.assertEqual(worker.state, "loading")
            replies.put({"ready": {"device": "gpu:0"}})
            worker.refresh()
        self.assertEqual(worker.state, "ready")

    def test_desktop_renderer_and_api_share_a_token_protected_origin(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            (path / "index.html").write_text("<title>MathCanvas</title>", encoding="utf-8")
            with patch.dict(os.environ, {"MATHCANVAS_GPU_PYTHON": "missing-in-test.exe"}):
                app = create_app(renderer=path, desktop_token="test-token")
            origin = f"http://127.0.0.1:{DESKTOP_PORT}"
            headers = {"X-MathCanvas-Token": "test-token"}
            with TestClient(app, base_url=origin) as client:
                self.assertEqual(client.get("/").status_code, 403)
                self.assertEqual(client.get("/api/v1/health").status_code, 403)
                self.assertEqual(client.get("/", headers=headers).text, "<title>MathCanvas</title>")
                self.assertEqual(client.get("/api/v1/health", headers=headers).json()["version"], "0.6.3")
                body = {"latex": "2+3"}
                self.assertEqual(client.post("/api/v1/solve-text", json=body, headers={
                    **headers, "Origin": "http://127.0.0.1:5173",
                }).status_code, 403)
                self.assertEqual(client.post("/api/v1/solve-text", json=body, headers={
                    **headers, "Origin": origin,
                }).json()["result"]["text"], "5")

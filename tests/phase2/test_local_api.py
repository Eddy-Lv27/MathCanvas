import os
from pathlib import Path
import subprocess
import sys
from queue import Queue
from time import monotonic
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.api import create_app
from backend.parser import MathError
from backend.recognition.raster import rasterize
from backend.workers import Session, Worker


class LocalApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Exercise the real math subprocess. The missing GPU executable verifies graceful unavailability.
        with patch.dict(os.environ, {"MATHCANVAS_GPU_PYTHON": "missing-gpu-interpreter.exe"}):
            cls.client = TestClient(create_app(), base_url="http://127.0.0.1")
        cls.client.__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.client.__exit__(None, None, None)

    def test_text_api_uses_exact_engine_and_reports_domain(self):
        response = self.client.post("/api/v1/solve-text", json={"latex": "(x^2-1)/(x-1)"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["result"]["text"], "x + 1")
        self.assertEqual(response.json()["result"]["conditions"], [r"x \neq 1"])

    def test_formula_not_executed_outside_supported_syntax(self):
        result = self.client.post("/api/v1/solve-text", json={"latex": "1/0"})
        self.assertEqual((result.status_code, result.json()["error"]["code"]), (422, "UNDEFINED"))
        self.assertNotIn("result", result.json())

    def test_invalid_or_cross_page_ink_is_rejected(self):
        task = self.task()
        task["strokes"][0]["pageId"] = "another-page"
        result = self.client.post("/api/v1/tasks", json=task)
        self.assertEqual((result.status_code, result.json()["error"]["code"]), (422, "INVALID"))

    def test_unavailable_model_has_no_fallback_or_result(self):
        result = self.client.post("/api/v1/tasks", json=self.task())
        body = result.json()
        self.assertEqual((result.status_code, body["error"]["code"], body["revision"]),
                         (503, "MODEL_UNAVAILABLE", 2))
        self.assertNotIn("result", body)

    def test_http_requires_local_origin_and_bounded_json(self):
        settings = {"latex": "1+2"}
        self.assertEqual(self.client.get("/docs").status_code, 404)
        self.assertEqual(self.client.post("/api/v1/solve-text", json=settings,
                                          headers={"Origin": "https://example.com"}).status_code, 403)
        self.assertEqual(self.client.post("/api/v1/solve-text", content="{}").status_code, 415)
        self.assertEqual(self.client.post("/api/v1/solve-text", json=settings,
                                          headers={"Host": "example.com"}).status_code, 400)
        self.assertEqual(self.client.post("/api/v1/solve-text", content=b" " * 1_100_000,
                                          headers={"Content-Type": "application/json"}).status_code, 413)
        self.assertEqual(self.client.post("/api/v1/solve-text", json=settings,
                                          headers={"Origin": "http://127.0.0.1:5173"}).status_code, 200)

    @staticmethod
    def task():
        return {"taskId": "task", "pageId": "page", "regionId": "ink", "revision": 2,
                "strokes": [{"id": "stroke", "pageId": "page", "width": 2,
                             "points": [{"x": 2, "y": 8, "t": 0, "pressure": 0.8}]}]}


class InkRasterTests(unittest.TestCase):
    def test_white_crop_and_black_ink_are_translation_invariant(self):
        def render(dx, dy):
            return rasterize([{"width": 3, "points": [
                {"x": dx, "y": dy, "pressure": 1}, {"x": dx + 50, "y": dy + 15, "pressure": 0.5},
            ]}, {"width": 2, "points": [{"x": dx + 20, "y": dy + 25, "pressure": 1}]}])
        image = render(0, 0)
        self.assertEqual(image.tobytes(), render(-200, 120).tobytes())
        self.assertEqual(image.getpixel((0, 0)), 255)
        self.assertEqual(image.getextrema(), (0, 255))


class WorkerDeadlineTests(unittest.TestCase):
    def test_timeout_terminates_child_and_recovers(self):
        worker = Worker("math", Path(sys.executable))
        # Deliberately stalled fixture process. Requests after timeout use the real math worker.
        process = subprocess.Popen(
            [sys.executable, "-c", "import sys,time; sys.stdin.readline(); time.sleep(10)"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8",
        )
        worker.session = Session(process, Queue(), monotonic())
        worker.state = "ready"
        try:
            with self.assertRaises(MathError) as caught:
                worker.call("1+1", monotonic() + 0.08)
            self.assertEqual(caught.exception.code, "TIMEOUT")
            self.assertIsNotNone(process.poll())
            self.assertNotEqual(worker.session.process.pid, process.pid)
            self.assertEqual(worker.call("1+1", monotonic() + 3)["result"]["text"], "2")
        finally:
            worker.stop()

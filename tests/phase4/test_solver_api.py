import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.api import create_app
from backend.workers import Worker


class SolverApiTests(unittest.TestCase):
    ref = {"taskId": "solve-request", "pageId": "page", "regionId": "relation", "revision": 4}

    def setUp(self):
        with patch.dict(os.environ, {"MATHCANVAS_GPU_PYTHON": "fixture-no-gpu.exe"}):
            self.client = self.enterContext(TestClient(create_app(), base_url="http://127.0.0.1"))

    def test_text_is_explicit_and_returns_a_versioned_solution(self):
        payload = {"latex": "x^2-5x+6=0", "task": self.ref, "deadlineMs": 1500}
        self.assertEqual(self.client.post("/api/v1/solve-text", json=payload).status_code, 422)
        reply = self.client.post("/api/v1/solve-text", json={**payload, "action": "solve"})
        self.assertEqual(reply.status_code, 200)
        data = reply.json()
        self.assertEqual({key: data[key] for key in self.ref}, self.ref)
        self.assertEqual(data["result"]["values"], [["2"], ["3"]])

    @classmethod
    def ink(cls):
        return {**cls.ref, "action": "solve", "strokes": [
            {"id": "upper", "points": [{"x": 2, "y": 11, "t": 0, "pressure": 1}], "width": 2},
            {"id": "lower", "points": [{"x": 2, "y": 62, "t": 1, "pressure": 1}], "width": 2},
        ], "rows": [["upper"], ["lower"]]}

    def test_ordered_rows_share_one_deadline_and_feed_the_real_math_worker(self):
        traces = []
        real_call = Worker.call

        def instrument(worker, payload, deadline, cancelled):
            if worker.kind == "math":
                traces.append(("math", payload, deadline))
                return real_call(worker, payload, deadline, cancelled)
            y = payload[0]["points"][0]["y"]
            traces.append(("gpu", y, deadline))
            # Controlled OCR fixture. The browser suite exercises the real GPU.
            text = "x+y=5" if y == 11 else "2×-y=1"
            return {"recognized": {"latex": text, "model": "test stub"}, "preprocess": 2, "recognize": 3}

        with patch.object(Worker, "call", instrument):
            response = self.client.post("/api/v1/tasks", json=self.ink())
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["recognized"]["latex"], "x+y=5\n2×-y=1")
        self.assertEqual(data["recognized"]["correction"]["applied"], "x+y=5\n2x-y=1")
        self.assertEqual(data["result"]["values"], [["2", "3"]])
        self.assertEqual(data["timingsMs"]["recognize"], 6)
        self.assertEqual([(worker, item) for worker, item, _ in traces],
                         [("gpu", 11), ("gpu", 62), ("math", {"latex": "x+y=5\n2×-y=1", "action": "solve",
                                                              "ink": True, "requireEquals": False})])
        self.assertEqual(len({deadline for _, _, deadline in traces}), 1)

    def test_incompatible_trigger_and_invalid_row_partitions_are_rejected(self):
        for updates in (
            {"trigger": {"type": "equals"}}, {"action": "calculate"}, {"rows": [["upper"], ["upper"]]},
            {"rows": [["upper"], ["missing"]]}, {"rows": [["upper"]]}, {"rows": [[], ["lower"]]},
        ):
            with self.subTest(updates=updates):
                response = self.client.post("/api/v1/tasks", json={**self.ink(), **updates})
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json()["error"]["code"], "INVALID")

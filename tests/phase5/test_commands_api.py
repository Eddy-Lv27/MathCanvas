import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.api import create_app
from backend.workers import Worker


def stroke(name):
    return {"id": name, "width": 2, "points": [{"x": 2, "y": 3, "t": 1, "pressure": 1}]}


class CommandApiTests(unittest.TestCase):
    ref = {"taskId": "job", "pageId": "page", "regionId": "region", "revision": 5}

    def setUp(self):
        with patch.dict(os.environ, {"MATHCANVAS_GPU_PYTHON": "fixture-no-paddle.exe"}):
            self.client = self.enterContext(TestClient(create_app(), base_url="http://127.0.0.1"))
        self.trace = []
        self.action = "plot"
        original = Worker.call

        def instrument(worker, payload, deadline, cancelled):
            self.trace.append((worker.kind, payload, deadline))
            # Transport-only fixtures for the two pretrained recognition modules.
            if worker.kind == "command":
                return {"action": self.action, "text": "图：", "score": .99, "durationMs": 2}
            if worker.kind == "gpu":
                return {"recognized": {"latex": "y=1/x"}, "preprocess": 2, "recognize": 3}
            return original(worker, payload, deadline, cancelled)

        self.enterContext(patch.object(Worker, "call", instrument))

    def submit(self, **overrides):
        return self.client.post("/api/v1/tasks", json={
            **self.ref, "action": "command", "strokes": [stroke("math")], "commandStrokes": [stroke("cue")],
            **overrides,
        })

    def test_command_formula_and_plot_share_a_single_budget(self):
        reply = self.submit()
        self.assertEqual(reply.status_code, 200)
        result = reply.json()
        self.assertEqual(result["revision"], 5)
        self.assertEqual(result["result"]["kind"], "graph")
        self.assertEqual([entry[0] for entry in self.trace], ["command", "gpu", "math"])
        self.assertEqual(len({entry[2] for entry in self.trace}), 1)
        self.assertEqual(len(self.trace[0][1]), 1)
        self.assertEqual(len(self.trace[1][1]), 1)

    def test_ambiguity_and_unknown_label_never_run_formula_recognition(self):
        reply = self.submit(strokes=[])
        self.assertEqual(reply.json()["error"]["code"], "AMBIGUOUS")
        self.assertEqual(reply.json()["command"]["action"], "plot")
        self.action = None
        reply = self.submit()
        self.assertEqual(reply.json()["error"]["code"], "NOT_COMMAND")
        self.assertNotIn("result", reply.json())
        self.assertEqual([entry[0] for entry in self.trace], ["command", "command"])

    def test_duplicate_ink_between_command_and_expression_is_invalid(self):
        reply = self.submit(commandStrokes=[stroke("math")])
        self.assertEqual(reply.json()["error"]["code"], "INVALID")
        self.assertEqual(self.trace, [])

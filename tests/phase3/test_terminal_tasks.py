from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
from threading import Event
from time import monotonic
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.api import create_app
from backend.parser import MathError
from backend.workers import Worker


class TerminalTaskTests(unittest.TestCase):
    ref = {"taskId": "attempt", "pageId": "notebook", "regionId": "formula", "revision": 3}
    strokes = [{"id": "stroke", "width": 2, "points": [{"x": 3, "y": 4, "t": 0, "pressure": 1}]}]
    worker_methods = Worker.start, Worker.call

    def setUp(self):
        # The GPU stub supplies controlled transcripts. The isolated SymPy worker is real.
        self.gpu_call = patch.object(Worker, "call", autospec=True).start()
        self.gpu_start = patch.object(Worker, "start", autospec=True).start()
        self.addCleanup(patch.stopall)
        self.real_start, self.real_call = self.worker_methods
        self.gpu_start.side_effect = lambda worker: self.real_start(worker) if worker.kind == "math" else None
        self.client = self.enterContext(TestClient(create_app(), base_url="http://127.0.0.1"))
        self.recognize("2+3=")

    def recognize(self, latex):
        def call(worker, payload, deadline, cancelled):
            if worker.kind == "math":
                return self.real_call(worker, payload, deadline, cancelled)
            return {"recognized": {"latex": latex, "model": "test stub"}, "preprocess": 0, "recognize": 0}
        self.gpu_call.side_effect = call

    def submit(self, automatic=True):
        return self.client.post("/api/v1/tasks", json={
            **self.ref, "strokes": self.strokes, **({"trigger": {"type": "equals"}} if automatic else {}),
        })

    def test_auto_requires_single_terminal_equals_but_manual_does_not(self):
        for latex, status, code in [
            ("2+3=", 200, None), ("2+3", 422, "UNCERTAIN"), ("2+3=5", 422, "UNSUPPORTED"),
            ("2+3==", 422, "UNSUPPORTED"), ("2+3=5=", 422, "UNSUPPORTED"), ("=", 422, "INVALID"),
        ]:
            with self.subTest(latex=latex):
                self.recognize(latex)
                response = self.submit()
                data = response.json()
                self.assertEqual(response.status_code, status)
                self.assertEqual(data["recognized"]["latex"], latex)
                self.assertEqual({key: data[key] for key in self.ref}, self.ref)
                if code:
                    self.assertEqual(data["error"]["code"], code)
                    self.assertNotIn("result", data)
                else:
                    self.assertEqual(data["result"]["text"], "5")
        self.recognize("2+3")
        self.assertEqual(self.submit(automatic=False).json()["result"]["text"], "5")

    def test_automatic_ignores_function_definitions_and_marks_polynomials(self):
        for latex in ("y=", "y=x^2", r"{\mathsf{Y}}=", r"f\left(x\right)=", "g(x)="):
            with self.subTest(latex=latex):
                self.recognize(latex)
                response = self.submit()
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["status"], "ignored")
                self.assertNotIn("result", response.json())
        self.recognize("x^2-x^2=")
        result = self.submit().json()["result"]
        self.assertEqual(result["text"], "0")
        self.assertIs(result["polynomial"], True)
        self.assertNotIn("polynomial", self.submit(automatic=False).json()["result"])
        self.recognize("2+3=")
        self.assertNotIn("polynomial", self.submit().json()["result"])

    def test_corrected_text_returns_task_identity_and_domain(self):
        data = self.client.post("/api/v1/solve-text", json={
            "task": self.ref, "latex": "(x^2-1)/(x-1)",
        }).json()
        self.assertEqual({key: data[key] for key in self.ref}, self.ref)
        self.assertEqual(data["result"]["text"], "x + 1")
        self.assertEqual(data["result"]["conditions"], [r"x \neq 1"])

    def test_ink_corrections_keep_the_original_and_never_rewrite_manual_text(self):
        for raw, corrected, answer in (
            ("l+2=", "1+2=", "3"), (r"\ell+2=", "1+2=", "3"),
            (r"\mathrm{l}\,+2=", "1 +2=", "3"), (r"\mathrm{l n}(e)=", "ln(e)=", "1"),
            ("s+2=", "5+2=", "7"), ("o+2=", "0+2=", "2"), ("B+2=", "8+2=", "10"),
            ("l23+5=", "123+5=", "128"), ("3.l4=", "3.14=", "157/50"),
            ("1n(10)=", "ln(10)=", "log(10)"), ("1n 10=", "ln 10=", "log(10)"),
            ("1og₂(8)=", "log₂(8)=", "3"), (r"l0g_{2}(8)=", r"log_{2}(8)=", "3"),
            (r"5in(\pi/6)=", r"sin(\pi/6)=", "1/2"), ("(os(π)=", "cos(π)=", "-1"),
            (r"\mathrm{c0s}\left(π\right)=", r"cos\left(π\right)=", "-1"),
            ("sin c 30°)=", "sin ( 30°)=", "1/2"), ("2c3+4)=", "2(3+4)=", "14"),
            ("25in(30°)=", "2sin(30°)=", "1"), ("s1n(30°)+1n(e)=", "sin(30°)+ln(e)=", "3/2"),
        ):
            with self.subTest(raw=raw):
                self.recognize(raw)
                data = self.submit().json()
                self.assertEqual(data["recognized"]["latex"], raw)
                self.assertEqual(data["recognized"]["correction"]["applied"], corrected)
                self.assertEqual(data["result"]["text"], answer)
        self.recognize("3x4=")
        data = self.submit().json()
        self.assertEqual(data["result"]["text"], "12")
        self.assertEqual(data["recognized"]["correction"], {"applied": "3*4=", "alternatives": ["3*x*4="]})
        self.recognize("l+2")
        self.assertEqual(self.submit(automatic=False).json()["result"]["text"], "3")
        self.assertNotIn("result", self.submit().json())
        text = self.client.post("/api/v1/solve-text", json={"task": self.ref, "latex": "1n(10)="}).json()
        self.assertEqual(text["result"]["text"], "10*n")
        self.assertNotIn("recognized", text)
        self.assertEqual(self.client.post("/api/v1/solve-text", json={"latex": "l+2"}).status_code, 422)

    def test_preserve_supported_ink_and_do_not_compute_ambiguous_or_undefined_input(self):
        for raw in ("1+2=", "ln(e)=", "5x+2=", "c(x+1)=", "a+b+c=", "b+2=", "z+3=", "x×-2=",
                    "2×-3=", "n+2=", "e+1=", "π+2=", r"\frac{1}{2}=", "log₂(8)=", "11n(10)="):
            with self.subTest(raw=raw):
                self.recognize(raw)
                data = self.submit().json()
                self.assertEqual(data["status"], "completed")
                self.assertNotIn("correction", data["recognized"])
        self.recognize("sin(n/2)=")
        self.assertEqual(self.submit().json()["recognized"]["correction"], {"alternatives": ["sin(π/2)="]})
        self.recognize("2c(x)+3c(y))=")
        data = self.submit().json()
        self.assertEqual(data["error"]["code"], "UNCERTAIN")
        self.assertNotIn("result", data)
        self.assertEqual(data["recognized"]["correction"], {
            "needsChoice": True, "alternatives": ["2((x)+3c(y))=", "2c(x)+3((y))="],
        })
        for raw, corrected, code in (("1n(-1)=", "ln(-1)=", "UNDEFINED"), ("1og(10)=", "log(10)=", "INVALID")):
            self.recognize(raw)
            data = self.submit().json()
            self.assertEqual(data["recognized"]["correction"]["applied"], corrected)
            self.assertEqual(data["error"]["code"], code)
            self.assertNotIn("result", data)
        for raw in ("l+l+l=", "q+2=", "5in(1)=3", "l+__import__('os')=", "1" * 513):
            self.recognize(raw)
            data = self.submit().json()
            self.assertNotIn("result", data)
            self.assertNotIn("correction", data["recognized"])

    def test_corrected_equation_and_plot_use_the_requested_operation(self):
        for raw, corrected, action, kind in (
            (r"x^2+3\times+2=0", "x^2+3x+2=0", "solve", "solution"),
            ("y=1n(x)", "y=ln(x)", "plot", "graph"),
            ("g(x)=5in(x)", "g(x)=sin(x)", "plot", "graph"),
        ):
            with self.subTest(raw=raw):
                self.recognize(raw)
                data = self.client.post("/api/v1/tasks", json={
                    **self.ref, "strokes": self.strokes, "action": action,
                }).json()
                self.assertEqual(data["recognized"]["correction"]["applied"], corrected)
                self.assertEqual(data["result"]["kind"], kind)
                if action == "solve":
                    self.assertEqual(data["result"]["values"], [["-2"], ["-1"]])
                else:
                    self.assertIn("expression", data["result"]["graph"])
                    self.assertEqual(self.submit().json()["status"], "ignored")

    def test_cancel_is_local_and_lookups_expire_when_task_finishes(self):
        entered = Event()

        def call(_worker, _payload, _deadline, cancelled):
            entered.set()
            if not cancelled.wait(3):
                raise MathError("TIMEOUT", "test fixture timed out")
            raise MathError("CANCELLED", "test fixture observed cancellation")

        self.gpu_call.side_effect = call
        path = "/api/v1/tasks/" + self.ref["taskId"]
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.submit)
            self.assertTrue(entered.wait(2))
            self.assertEqual(self.client.delete(path, headers={"Origin": "https://example.com"}).status_code, 403)
            self.assertTrue(self.client.delete(path).json()["cancelled"])
            response = pending.result(timeout=3)
        self.assertEqual(response.status_code, 409)
        data = response.json()
        self.assertEqual(data["error"]["code"], "CANCELLED")
        self.assertEqual(data["taskId"], self.ref["taskId"])
        self.assertNotIn("result", data)
        self.assertFalse(self.client.delete(path).json()["cancelled"])


class CancellationWorkerTests(unittest.TestCase):
    def test_cancelled_request_waiting_for_lock_does_not_restart_worker(self):
        worker = Worker("math", Path(sys.executable))
        worker.start()
        try:
            pid = worker.session.process.pid
            cancelled = Event()
            with worker.lock, ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(worker.call, "2+3", monotonic() + 3, cancelled)
                cancelled.set()
                with self.assertRaises(MathError) as raised:
                    pending.result(timeout=2)
            self.assertEqual(raised.exception.code, "CANCELLED")
            self.assertEqual(worker.call("2+3", monotonic() + 3)["result"]["text"], "5")
            self.assertEqual(worker.session.process.pid, pid)
        finally:
            worker.stop()

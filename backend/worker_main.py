"""Private stdin/stdout worker entry point for local computation and CUDA."""

import json
import os
from pathlib import Path
import sys
from time import perf_counter
import traceback

from .parser import MathError, function_definition


def math_service():
    from .engine import solve
    from .ink_correction import correct_ink
    from .plot import plot_function
    from .relations import solve_problem
    import sympy

    def evaluate(payload, response):
        if not isinstance(payload, dict):
            return solve(payload)
        latex, action = payload["latex"], payload["action"]
        terminal = payload.get("requireEquals", False)
        if terminal and function_definition(latex):
            return None
        if payload.get("ink"):
            correction = correct_ink(latex, action, terminal)
            if correction:
                response["correction"] = correction
                if correction.get("needsChoice"):
                    raise MathError("UNCERTAIN", "有几种可能的写法，请选择算式。")
                latex = correction.get("applied", latex)
        if action == "solve":
            return solve_problem(latex)
        if action == "plot":
            return plot_function(latex)
        return solve(latex, require_equals=terminal)

    def calculate(payload):
        start = perf_counter()
        response = {}
        try:
            response["result"] = evaluate(payload, response)
        except MathError as error:
            if "correction" not in response:
                raise
            # Keep the chosen expression visible even when e.g. ln(-1) is undefined.
            response["mathError"] = {"code": error.code, "message": str(error)}
        response["parseCompute"] = round((perf_counter() - start) * 1000, 3)
        return response

    calculate("1+1")
    return {"version": sympy.__version__}, calculate


def gpu_service():
    from PIL import Image, ImageDraw
    from .recognition.paddle_formula import PaddleFormula
    from .recognition.raster import rasterize

    model_dir = Path(__file__).resolve().parents[1] / "models" / "unimernet"
    adapter = PaddleFormula("unimernet", model_dir, "gpu", verify=True)
    warmup = Image.new("L", (130, 60), 255)
    drawing = ImageDraw.Draw(warmup)
    drawing.line((24, 16, 24, 42), fill=0, width=3)
    drawing.line((36, 30, 62, 30), fill=0, width=3)
    drawing.line((49, 17, 49, 43), fill=0, width=3)
    drawing.line((78, 16, 78, 42), fill=0, width=3)
    adapter.recognize(warmup)

    def recognize(strokes):
        start = perf_counter()
        image = rasterize(strokes)
        prepared = perf_counter()
        latex, warnings = adapter.recognize(image)
        return {
            "recognized": {
                "latex": latex.strip(), "model": adapter.metadata["name"],
                "modelVersion": adapter.metadata["revision"], "device": adapter.metadata["device"],
                "warnings": warnings,
            },
            "preprocess": round((prepared - start) * 1000, 3),
            "recognize": round((perf_counter() - prepared) * 1000, 3),
        }

    return adapter.metadata, recognize


def command_service():
    from .recognition.command import recognizer

    return recognizer(Path(__file__).resolve().parents[1] / "models" / "pp-ocrv5-mobile")


def main(kind):
    # Keep framework output off the private protocol, including native writes to stdout.
    with os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", buffering=1) as protocol:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())

        def emit(message):
            protocol.write(json.dumps(message, allow_nan=False) + "\n")

        try:
            start = perf_counter()
            metadata, handle = {"math": math_service, "gpu": gpu_service, "command": command_service}[kind]()
            emit({"ready": {**metadata, "startupMs": round((perf_counter() - start) * 1000, 3)}})
        except Exception:
            traceback.print_exc(file=sys.stderr)
            emit({"startupError": True})
            return 1
        for line in sys.stdin:
            try:
                emit({"value": handle(json.loads(line))})
            except MathError as error:
                emit({"error": {"code": error.code, "message": str(error)}})
            except Exception:
                traceback.print_exc(file=sys.stderr)
                emit({"error": {"code": "INTERNAL", "message": "本地工作进程未能完成此请求。"}})
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1]))

"""Local PP-OCRv5 recognition for separately cropped notebook commands."""

from hashlib import file_digest
from math import isfinite
import os
from time import perf_counter
from unicodedata import normalize

from .catalog import COMMAND_ASSET, MODEL_FILES
from .raster import rasterize


COMMANDS = {"解": "solve", "图": "plot"}
MIN_SCORE = 0.65


def classify(text, score):
    label = "".join(normalize("NFKC", text).split()).removesuffix(":")
    return COMMANDS.get(label) if isfinite(score) and score >= MIN_SCORE else None


def recognizer(model_dir):
    name, revision, *hashes = COMMAND_ASSET
    for filename, expected in zip(MODEL_FILES, hashes, strict=True):
        path = model_dir / filename
        with path.open("rb") as handle:
            if file_digest(handle, "sha256").hexdigest() != expected:
                raise ValueError(f"model SHA-256 mismatch: {path}")

    os.environ["PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK"] = "True"
    os.environ["PADDLE_PDX_DISABLE_DEVICE_FALLBACK"] = "True"
    os.environ["HF_HUB_OFFLINE"] = "1"
    import numpy as np
    import paddle
    import paddlex
    from paddlex.inference.utils.pp_option import PaddlePredictorOption
    from PIL import Image

    options = PaddlePredictorOption()
    options.run_mode = "paddle"
    options.cpu_threads = 2
    predictor = paddlex.create_predictor(model_name=name, model_dir=str(model_dir), device="cpu", pp_option=options)
    list(predictor.predict(np.asarray(Image.new("RGB", (80, 52), "white")), batch_size=1))

    def recognize(strokes):
        start = perf_counter()
        image = np.asarray(rasterize(strokes).convert("RGB"))
        output, = predictor.predict(image, batch_size=1)
        label = output["rec_text"]
        score = float(output["rec_score"])
        return {"text": label[:32], "score": score if isfinite(score) else 0,
                "action": classify(label, score), "model": name, "modelVersion": revision, "device": "cpu",
                "durationMs": round((perf_counter() - start) * 1000, 3)}

    return {"name": name, "device": "cpu", "revision": revision,
            "runtime": f"paddle {paddle.__version__}, paddlex {paddlex.__version__}"}, recognize

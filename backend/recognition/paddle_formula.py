"""The pinned, file-only PaddleX formula adapter."""

from hashlib import file_digest
import os

from .catalog import MODEL_FILES, PADDLE_ASSETS


class PaddleFormula:
    def __init__(self, model, model_dir, device, threads=4, verify=False):
        model_name, revision, *hashes = PADDLE_ASSETS[model]
        for filename, expected in zip(MODEL_FILES, hashes, strict=True):
            path = model_dir / filename
            if not path.is_file():
                raise FileNotFoundError(f"missing local model file: {path}")
            if verify:
                with path.open("rb") as handle:
                    if file_digest(handle, "sha256").hexdigest() != expected:
                        raise ValueError(f"model SHA-256 mismatch: {path}")

        os.environ["PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK"] = "True"
        os.environ["PADDLE_PDX_DISABLE_DEVICE_FALLBACK"] = "True"
        os.environ["HF_HUB_OFFLINE"] = "1"
        import paddle
        import paddlex
        from paddlex import create_predictor
        from paddlex.inference.utils.pp_option import PaddlePredictorOption

        gpu = device == "gpu"
        if gpu and (not paddle.is_compiled_with_cuda() or paddle.device.cuda.device_count() == 0):
            raise RuntimeError("Paddle cannot access GPU 0")
        target = "gpu:0" if gpu else "cpu"
        paddle.set_device(target)
        if gpu:
            # Confirm the requested device can actually run a CUDA operation before loading the predictor.
            paddle.ones([1]).numpy()
        option = PaddlePredictorOption()
        option.cpu_threads = threads
        option.run_mode = "paddle"
        self.predictor = create_predictor(model_name=model_name, model_dir=str(model_dir),
                                          device=target, pp_option=option)
        self.metadata = {"runtime": f"paddle {paddle.__version__}, paddlex {paddlex.__version__}",
                         "name": model_name, "revision": revision, "device": target,
                         "cuda_build": paddle.version.cuda(), "cudnn_build": paddle.version.cudnn(),
                         "gpu_available": paddle.is_compiled_with_cuda(),
                         "gpu": paddle.device.cuda.get_device_name() if gpu else None}

    def recognize(self, image):
        import numpy as np

        bgr = np.ascontiguousarray(np.asarray(image.convert("RGB"))[:, :, ::-1])
        results = list(self.predictor(bgr, batch_size=1))
        if len(results) != 1 or not isinstance(results[0]["rec_formula"], str):
            raise RuntimeError("PaddleX returned an invalid formula result")
        return results[0]["rec_formula"], []

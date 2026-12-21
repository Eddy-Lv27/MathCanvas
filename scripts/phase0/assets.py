"""Download or verify the phase-0 model artifacts and human test datasets."""

import argparse
import hashlib
from pathlib import Path, PurePosixPath
import subprocess
import sys
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[2]
if not __package__:
    sys.path.insert(0, str(ROOT))

from backend.recognition.catalog import COMMAND_ASSET, MODEL_FILES, PADDLE_ASSETS

COMER = "ee15cdbe02467fd29f386fd554b4bc2185110fcc"
INK_ON = "2585994ee11fe2ed98065c555c4aae8ee9096209"
RAW = "https://raw.githubusercontent.com"
HF = "https://huggingface.co"
CHECKPOINT = "epoch=151-step=57151-val_ExpRate=0.6365.ckpt"
ASSETS = {
    "comer-onnx": [
        (
            f"models/comer-onnx/{name}", f"{RAW}/kimseungdae/ink-on/{INK_ON}/public/models/comer/{name}",
            checksum,
        )
        for name, checksum in (
            ("encoder_int8.onnx", "272f17c7b120db61db6cd8d77e695d0139144044abd57d9b23284435a5d916fa"),
            ("decoder_int8.onnx", "658901d81ca3aa4b62b0da262e8fe67ebcfdac19cfb52ca2cfd076bebd481088"),
            ("vocab.json", "1d75cbbea3bed558683d7e9c3b3c72069ef2143a155d5f8c610f85a281af000c"),
        )
    ],
    "comer-pytorch": [
        (
            f"models/comer-pytorch/{CHECKPOINT}",
            f"{RAW}/Green-Wood/CoMER/{COMER}/lightning_logs/version_0/checkpoints/{CHECKPOINT}",
            "c3433f2eb70fafa829c424c922c2305f70ee50eee305674d0e9141e5db992808",
        ),
        (
            ".benchmark/upstream/comer-source.zip", f"https://codeload.github.com/Green-Wood/CoMER/zip/{COMER}",
            "de58b750e4a0e5b2e4bfbef4f181269797e9ac418df24fb68fbd5407e822e5d6",
        ),
    ],
    "data": [
        (
            "datasets/mathwriting-2024-excerpt.tgz",
            "https://storage.googleapis.com/mathwriting_data/mathwriting-2024-excerpt.tgz",
            "cba038def001480a89962b25cb20a60df4c4145e94c86ef9d2af65f192cb82bc",
        ),
        (
            "datasets/mathwriting-test.parquet",
            f"{HF}/datasets/deepcopy/MathWriting-human/resolve/"
            "d0a406be8326d3b482b5fa8c3a5a2144e7723e13/data/test-00000-of-00001-694f317d8b634199.parquet?download=true",
            "1e1aacf9dd8da974c0546cfe7db86b1269700ac0b1b9e43b561bcfdd1d344f82",
        ),
    ],
}
for key, (name, revision, *hashes) in (PADDLE_ASSETS | {"pp-ocrv5-mobile": COMMAND_ASSET}).items():
    ASSETS[key] = [
        (f"models/{key}/{filename}", f"{HF}/PaddlePaddle/{name}/resolve/{revision}/{filename}?download=true", checksum)
        for filename, checksum in zip(MODEL_FILES, hashes, strict=True)
    ]


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def verify_or_download(path, url, expected, mode):
    if path.is_file() and sha256(path) == expected:
        print(f"{expected}  {path.relative_to(ROOT)}", flush=True)
        return
    if mode == "verify":
        raise ValueError(f"Missing file or SHA256 mismatch: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".part", delete=False) as temporary:
        partial = Path(temporary.name)
    try:
        subprocess.run(
            ["curl.exe", "--fail", "--location", "--retry", "2", "--connect-timeout", "20",
             "--max-time", "900", "--output", str(partial), url],
            check=True,
        )
        found = sha256(partial)
        if found != expected:
            raise ValueError(f"SHA256 mismatch for {path.name}: {found} (expected {expected})")
        partial.replace(path)
        print(f"{expected}  {path.relative_to(ROOT)}", flush=True)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        raise RuntimeError(f"{exc}\nManual download: {url}\nSave to {path} and verify SHA256 {expected}") from exc
    finally:
        partial.unlink(missing_ok=True)


def prepare_comer_source(mode):
    source = ROOT / "models/comer-pytorch/source"
    archive = ROOT / ".benchmark/upstream/comer-source.zip"
    with zipfile.ZipFile(archive) as bundle:
        for entry in bundle.infolist():
            path = PurePosixPath(entry.filename)
            if path.parts[:2] != (f"CoMER-{COMER}", "comer") or path.suffix not in (".py", ".txt"):
                continue
            destination = source.joinpath(*path.parts[1:])
            if not destination.resolve().is_relative_to(source.resolve()):
                raise ValueError(f"unexpected source file: {path}")
            data = bundle.read(entry)
            if mode == "verify":
                if not destination.is_file() or destination.read_bytes() != data:
                    raise ValueError(f"Source file missing or modified: {destination}")
            else:
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["download", "verify"])
    parser.add_argument("groups", choices=tuple(ASSETS), nargs="+")
    args = parser.parse_args()
    for group in args.groups:
        for relative, url, checksum in ASSETS[group]:
            verify_or_download(ROOT / relative, url, checksum, args.mode)
        if group == "comer-pytorch":
            prepare_comer_source(args.mode)


if __name__ == "__main__":
    main()

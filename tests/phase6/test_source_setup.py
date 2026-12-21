"""Offline tests of the source bootstrap. No real model or network required."""
from hashlib import sha256
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from scripts import source_setup


class SourceDownloadTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "example.dat"
        self.part = self.path.with_suffix(".dat.part")
        self.args = self.path, "https://example.invalid/model", sha256(b"complete").hexdigest()

    @patch("scripts.source_setup.subprocess.run")
    def test_cached_models_are_offline(self, run):
        self.path.write_bytes(b"complete")
        source_setup.ensure_file(*self.args)
        run.assert_not_called()

    @patch("scripts.source_setup.subprocess.run")
    def test_interrupted_download_resumes(self, run):
        self.part.write_bytes(b"comp")
        def finish(command, **kwargs):
            self.assertIn("--continue-at", command)
            with self.part.open("ab") as stream:
                stream.write(b"lete")
            return Mock(returncode=0)
        run.side_effect = finish
        source_setup.ensure_file(*self.args)
        self.assertEqual(self.path.read_bytes(), b"complete")
        self.assertFalse(self.part.exists())

    @patch("scripts.source_setup.subprocess.run")
    def test_bad_data_never_overwrites_existing_file(self, run):
        self.path.write_bytes(b"old")
        def corrupt(*args, **kwargs):
            self.part.write_bytes(b"bad data")
            return Mock(returncode=0)
        run.side_effect = corrupt
        with self.assertRaisesRegex(RuntimeError, "SHA-256"):
            source_setup.ensure_file(*self.args)
        self.assertEqual(self.path.read_bytes(), b"old")
        self.assertFalse(self.part.exists())

    @patch("scripts.source_setup.ensure_file")
    def test_only_two_runtime_models(self, ensure):
        source_setup.ensure_models()
        self.assertEqual(ensure.call_count, 6)
        self.assertEqual({c.args[0].parent.name for c in ensure.call_args_list},
                         {"unimernet", "pp-ocrv5-mobile"})

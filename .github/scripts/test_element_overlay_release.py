"""Synthetic build-planning checks; no app builds, network or production calls."""
import importlib.util
import json
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

SPEC = importlib.util.spec_from_file_location(
    "element_overlay_release", Path(__file__).with_name("element-overlay-release.py")
)
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)


class IdentityTest(unittest.TestCase):
    def test_docs_only_change_reuses_key_but_overlay_change_does_not(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)

            def git(*args):
                return subprocess.check_output(
                    ["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", *args],
                    cwd=root,
                ).decode().strip()

            def write(relative, value):
                path = root / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(value, encoding="utf-8")

            def commit_identity():
                git("add", ".")
                git("commit", "--quiet", "-m", "fixture")
                return release.build_identity(root, git("rev-parse", "HEAD"))

            git("init", "--quiet")
            for path in release.INPUT_PATHS:
                write(f"{path}/fixture" if path.endswith(("/media", "/styles", "/src", "/overlay_patches")) else path, "fixture")
            write("upstream.lock.json", json.dumps({"components": {"element": {
                "repository": release.UPSTREAM, "version": "v1.12.35", "revision": "a" * 40,
            }}}))
            upstream, original = commit_identity()
            self.assertEqual(upstream, "a" * 40)

            write("element-web-overlay/static-release.md", "docs only")
            self.assertEqual(commit_identity(), (upstream, original))

            write("element-web-overlay/overlay_patches/fixture", "changed patch source")
            self.assertNotEqual(commit_identity(), (upstream, original))


class ReuseTest(unittest.TestCase):
    now = datetime(2026, 12, 10, tzinfo=timezone.utc)
    name = "tavern-element-web-" + "a" * 64
    source = "b" * 40
    digest = "sha256:" + "c" * 64

    def fixture(self):
        return {
            "id": 11, "name": self.name, "digest": self.digest, "size_in_bytes": 123,
            "expired": False, "expires_at": (self.now + timedelta(hours=1)).isoformat(),
            "workflow_run": {
                "id": 21, "repository_id": 31, "head_repository_id": 31,
                "head_branch": "main", "head_sha": self.source,
            },
        }, {
            "id": 21, "path": release.WORKFLOW + "@main", "event": "push", "status": "completed",
            "head_branch": "main", "head_sha": self.source, "conclusion": "success",
        }

    def resolve(self, artifact, run, *, candidate=None):
        if candidate is None:
            candidate = {**artifact, "id": 12, "name": release.ARTIFACT}

        def api(path):
            if path == f"actions/artifacts?name={self.name}&per_page=20":
                return {"artifacts": [artifact]}
            if path == "actions/runs/21":
                return run
            self.assertEqual(path, f"actions/runs/21/artifacts?name={release.ARTIFACT}&per_page=10")
            return {"artifacts": [candidate]}
        return release.reusable_artifact(api, self.name, 31, 41, self.now)

    def test_reuses_same_repo_successful_main_artifact(self):
        self.assertEqual(self.resolve(*self.fixture()), (12, 21, self.source, self.digest))

    def test_marker_is_not_a_substitute_for_the_fixed_candidate(self):
        artifact, run = self.fixture()
        self.assertIsNone(self.resolve(artifact, run, candidate=artifact))
        candidate = {**artifact, "name": release.ARTIFACT, "expired": True}
        self.assertIsNone(self.resolve(artifact, run, candidate=candidate))

    def test_rejects_expired_other_branch_fork_or_unverified_creator(self):
        for producer_check, bad_value in (("head_repository_id", 51), ("head_branch", "review")):
            with self.subTest(producer_check=producer_check):
                artifact, run = self.fixture()
                artifact["workflow_run"][producer_check] = bad_value
                self.assertIsNone(self.resolve(artifact, run))
        for check, bad_value in (
            ("expires_at", self.now.isoformat()),
            ("expires_at", (self.now + timedelta(minutes=14)).isoformat()),
            ("digest", None),
            ("expired", True),
        ):
            with self.subTest(check=check, bad_value=bad_value):
                artifact, run = self.fixture()
                artifact[check] = bad_value
                self.assertIsNone(self.resolve(artifact, run))
        for check, bad_value in (
            ("path", ".github/workflows/unrelated.yml@main"),
            ("conclusion", "failure"), ("head_sha", "e" * 40),
        ):
            with self.subTest(check=check):
                artifact, run = self.fixture()
                run[check] = bad_value
                self.assertIsNone(self.resolve(artifact, run))


if __name__ == "__main__":
    unittest.main()
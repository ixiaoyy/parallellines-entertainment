"""Plan a Tavern static candidate; never writes to production or downloads an artifact."""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.request import Request, urlopen

REPOSITORY = "ixiaoyy/parallellines-entertainment"
WORKFLOW = ".github/workflows/element-overlay.yml"
UPSTREAM = "https://github.com/element-hq/element-web"
ARTIFACT = "tavern-element-web"
INPUT_PATHS = (
    WORKFLOW,
    ".github/scripts/element-overlay-release.py",
    "element-web-overlay/apply.py",
    "element-web-overlay/overlay_patches",
    "element-web-overlay/build.sh",
    "element-web-overlay/check-static-cohort.py",
    "element-web-overlay/src",
    "element-web-overlay/styles",
    "element-web-overlay/media",
)
SHA = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")


def build_identity(root: Path, revision: str) -> tuple[str, str]:
    """Hash only tracked build inputs and the pinned upstream Element source."""
    if not SHA.fullmatch(revision):
        raise ValueError("an exact full repository SHA is required")

    def git(*args: str) -> bytes:
        return subprocess.check_output(["git", *args], cwd=root)

    if git("rev-parse", "HEAD").strip().decode() != revision:
        raise ValueError("checkout must match the requested revision")
    locked = json.loads(git("show", f"{revision}:upstream.lock.json"))["components"]["element"]
    upstream_revision = locked["revision"]
    if locked["repository"] != UPSTREAM or not SHA.fullmatch(upstream_revision):
        raise ValueError("expected a pinned official Element revision")
    tree = git("ls-tree", "-r", "-z", revision, "--", *INPUT_PATHS)
    rows = [row.split(b"\t", 1) for row in tree.split(b"\0") if row]
    if any(meta.split(b" ", 1)[0] not in {b"100644", b"100755"} for meta, _ in rows):
        raise ValueError("build inputs must be regular tracked files")
    tracked = {path for _, path in rows}
    for path in INPUT_PATHS:
        name = path.encode("utf-8")
        if not any(item == name or item.startswith(name + b"/") for item in tracked):
            raise ValueError(f"missing tracked build input: {path}")
    lock_identity = json.dumps(
        [UPSTREAM, upstream_revision, locked["version"], os.getenv("VITE_UMAMI_ANALYTICS_ENABLED") == "true"],
        ensure_ascii=True
    ).encode("ascii")
    return upstream_revision, hashlib.sha256(b"tavern-static-v1\0" + lock_identity + tree).hexdigest()


def reusable_artifact(api, name: str, repository_id: int, current_run_id: int, now: datetime):
    """Return an unexpired artifact backed by this repository's successful main workflow."""
    listing = api(f"actions/artifacts?name={name}&per_page=20")
    for artifact in listing["artifacts"]:
        creator = artifact.get("workflow_run") or {}
        artifact_id, run_id = artifact.get("id"), creator.get("id")
        revision, digest = creator.get("head_sha", ""), artifact.get("digest") or ""
        if (
            artifact.get("name") != name
            or artifact.get("expired") is not False
            or not artifact.get("size_in_bytes", 0)
            or type(artifact_id) is not int
            or artifact_id < 1
            or type(run_id) is not int
            or run_id < 1
            or run_id == current_run_id
            or creator.get("head_branch") != "main"
            or creator.get("repository_id") != repository_id
            or creator.get("head_repository_id") != repository_id
            or not SHA.fullmatch(revision)
            or not DIGEST.fullmatch(digest)
        ):
            continue
        expires = datetime.fromisoformat(artifact["expires_at"])
        if expires <= now + timedelta(minutes=15):
            continue
        run = api(f"actions/runs/{run_id}")
        if (
            run.get("id") == run_id
            and run.get("path", "").removesuffix("@main") == WORKFLOW
            and run.get("event") in {"push", "workflow_dispatch"}
            and run.get("head_branch") == "main"
            and run.get("head_sha") == revision
            and run.get("status") == "completed"
            and run.get("conclusion") == "success"
        ):
            # Keep the historical downloadable artifact name. The fingerprint marker has
            # no payload to deploy; it points to a candidate from the same successful run.
            candidates = api(f"actions/runs/{run_id}/artifacts?name={ARTIFACT}&per_page=10")
            for candidate in candidates["artifacts"]:
                candidate_id = candidate.get("id")
                candidate_digest = candidate.get("digest") or ""
                if (
                    candidate.get("name") == ARTIFACT
                    and candidate.get("expired") is False
                    and candidate.get("size_in_bytes", 0) > 0
                    and type(candidate_id) is int
                    and candidate_id > 0
                    and DIGEST.fullmatch(candidate_digest)
                    and datetime.fromisoformat(candidate["expires_at"]) > now + timedelta(minutes=15)
                ):
                    return candidate_id, run_id, revision, candidate_digest
    return None


def main() -> None:
    # Workflow is hosted on GitHub.com only; never send a token to a caller-selected URL.
    if os.environ["GITHUB_REPOSITORY"] != REPOSITORY:
        raise ValueError("unexpected repository")
    revision, key = build_identity(Path.cwd(), os.environ["GITHUB_SHA"])
    name = f"{ARTIFACT}-key-{key}"
    outputs = {"upstream_revision": revision, "marker_name": name, "reuse": "false"}

    if os.environ["GITHUB_REF"] == "refs/heads/main" and os.getenv("FORCE_REBUILD") != "true":
        def api(resource: str):
            request = Request(
                f"https://api.github.com/repos/{REPOSITORY}/{resource}",
                headers={
                    "Accept": "application/vnd.github+json",
                    "Authorization": f"Bearer {os.environ['GH_TOKEN']}",
                    "X-GitHub-Api-Version": "2022-11-28",
                },
            )
            with urlopen(request, timeout=8) as response:
                return json.load(response)

        try:
            found = reusable_artifact(
                api, name, int(os.environ["GITHUB_REPOSITORY_ID"]),
                int(os.environ["GITHUB_RUN_ID"]), datetime.now(timezone.utc),
            )
        except (OSError, ValueError, KeyError, TypeError):
            print("Prior successful artifact could not be verified; building a fresh candidate.")
        else:
            if found is not None:
                artifact_id, run_id, source, digest = found
                outputs.update(
                    reuse="true", prior_artifact_id=str(artifact_id), prior_run_id=str(run_id),
                    prior_source=source, prior_digest=digest,
                )
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        for key, value in outputs.items():
            print(f"{key}={value}", file=output)


if __name__ == "__main__":
    main()

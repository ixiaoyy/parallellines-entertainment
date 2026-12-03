#!/usr/bin/env python3
"""Install/roll back only the in-process Tavern account projection configuration."""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import stat
import subprocess
import sys
import tempfile

import yaml


HERE = Path(__file__).resolve().parent
COMMON = runpy.run_path(str(HERE / "element-appearance.py"))
ROOT, STATE = (COMMON[k] for k in ("ROOT", "STATE"))
require, digest, encode, private_read, update_private, mounted_write = (
    COMMON[k] for k in ("require", "digest", "encode", "private_read", "update_private", "mounted_write")
)
WORK = ROOT / "runtime/tavern-account-provision-v1"
JOURNAL = WORK / "transition.json"
PARENT = ROOT / "runtime/tavern-flux-module-v1"
DATA = ROOT / "data/synapse"
MODULE = DATA / "tavern_account_provision.py"
TOKEN = DATA / "tavern-account-provision-token"
SOURCE = HERE.parent / "synapse-modules/tavern_account_provision.py"
OVERLAY = HERE.parent / "config/synapse-tavern-account-provision.yaml"
PROBE_CLI = HERE / "tavern-account-provision.py"
MODULE_ENTRY = {"module": "data.tavern_account_provision.TavernAccountProvision",
                "config": {"single_process": True}}
# Only the known projection is appended. All existing module configuration is preserved.
PRIOR_MODULES = ("data.tavern_invites.TavernInvites", "data.tavern_flux.TavernFlux")
MOUNTED = ("synapse", "prepared")
IDENTITY = ("uid", "gid", "mode", "device", "inode")
PROGRAM_FIELDS = {"extension_sha256", "native_source_sha256", "previous_program_sha256",
                  "program_sha256", "recovery_operation_revision"}
HASH = re.compile(r"[0-9a-f]{64}\Z")
ROUTE = "/_parallellines/tavern-account-provision/v1"


def source_bytes():
    module = SOURCE.read_bytes()
    require(0 < len(module) <= 48 * 1024 and OVERLAY.stat().st_size <= 4096
            and yaml.safe_load(OVERLAY.read_bytes()) == {"modules": [MODULE_ENTRY]},
            "unexpected_projection_source")
    compile(module, str(SOURCE), "exec")
    return module


def append_module(raw):
    """Preserve non-modules bytes and prove the candidate changes only one YAML value."""
    source = raw.decode("utf-8")
    baseline = yaml.safe_load(source)
    entries = baseline.get("modules") if isinstance(baseline, dict) else None
    require(isinstance(entries, list) and all(isinstance(x, dict) for x in entries)
            and tuple(x.get("module") for x in entries) == PRIOR_MODULES,
            "unexpected_live_synapse_modules")
    tree = yaml.compose(source)
    nodes = [v for k, v in tree.value if k.value == "modules"]
    require(len(nodes) == 1 and isinstance(nodes[0], yaml.SequenceNode) and not nodes[0].flow_style,
            "projection_modules_sequence_required")
    node = nodes[0]
    line_end = node.end_mark.line
    lines = source.splitlines(keepends=True)
    if node.end_mark.column:
        require(node.end_mark.index == len(source), "unexpected_synapse_modules_boundary")
        line_end = len(lines)
    prefix, suffix = "".join(lines[:line_end]), "".join(lines[line_end:])
    if not prefix.endswith("\n"):
        prefix += "\n"
    entry = "".join(" " * node.start_mark.column + piece + "\n"
                    for piece in yaml.safe_dump([MODULE_ENTRY], sort_keys=False).splitlines())
    updated = prefix + entry + suffix
    require(yaml.safe_load(updated) == {**baseline, "modules": [*entries, MODULE_ENTRY]},
            "projection_changed_unrelated_synapse_configuration")
    return updated.encode("utf-8")


def require_parent_receipt(parent_raw, current_raw, parent_program, current_program):
    prior, current = json.loads(parent_raw), json.loads(current_raw)
    require(HASH.fullmatch(parent_program or "") and HASH.fullmatch(current_program or "")
            and prior.get("program_sha256") == parent_program
            and current.get("program_sha256") == current_program,
            "projection_parent_program_mismatch")
    delta = {key for key in prior.keys() | current.keys() if prior.get(key) != current.get(key)}
    if not delta:
        require(parent_raw == current_raw, "projection_parent_receipt_bytes_changed")
        return
    require(delta == PROGRAM_FIELDS and current.get("previous_program_sha256") == parent_program,
            "projection_unknown_parent_receipt_delta")


def identities(meta):
    return {k: meta[k] for k in IDENTITY}


def read_layer(native, sso, value, paths):
    sso.assert_targets(value, side="after")
    native.preparation_record()
    old, info = {}, {}
    for key, path in paths.items():
        old[key], info[key] = sso.file_snapshot(path)
    require(old["synapse"] == sso.backup_content(value, "synapse", "after")
            and old["prepared"] == sso.backup_content(value, "prepared", "after")
            and old["synapse"] == old["synapse_after"] and old["prepared"] == old["prepared_after"],
            "projection_sso_after_images_mismatch")
    parent = json.loads(private_read(PARENT / "transition.json"))
    require(parent.get("status") == "active" and not parent.get("intent")
            and set(parent.get("hashes", {}).get("after", {})) == set(paths)
            and set(parent.get("inode", {})) == set(MOUNTED),
            "projection_parent_transition_not_active")
    parent_data = {k: private_read(PARENT / (k + ".after")) for k in paths}
    require({k: digest(v) for k, v in parent_data.items()} == parent["hashes"]["after"]
            and all(parent_data[k] == old[k] for k in paths if k != "receipt")
            and all(parent["inode"][k] == identities(info[k]) for k in MOUNTED),
            "projection_parent_snapshot_mismatch")
    require_parent_receipt(parent_data["receipt"], old["receipt"],
                           parent.get("program_sha256"), value.get("program_sha256"))
    return old, {k: identities(info[k]) for k in MOUNTED}


def save_journal(record):
    update_private(JOURNAL, encode(record))


def begin(native, sso, value, paths, module):
    before, inode = read_layer(native, sso, value, paths)
    synapse = append_module(before["synapse"])
    prepared = json.loads(before["prepared"])
    prepared["private_files"]["data/synapse/homeserver.yaml"] = digest(synapse)
    prepared = encode(prepared)
    receipt = json.loads(before["receipt"])
    receipt["after"]["synapse"]["sha256"] = digest(synapse)
    receipt["after"]["prepared"]["sha256"] = digest(prepared)
    after = {"synapse": synapse, "prepared": prepared,
             "synapse_after": synapse, "prepared_after": prepared, "receipt": encode(receipt)}
    hashes = {}
    for side, group in (("before", before), ("after", after)):
        hashes[side] = {}
        for name, content in group.items():
            sso.save_private_snapshot(WORK / (name + "." + side), content)
            hashes[side][name] = digest(content)
    record = {
        "status": "prepared", "hashes": hashes, "inode": inode,
        "program_sha256": value["program_sha256"], "module_sha256": digest(module),
        "parent_transition_sha256": digest(private_read(PARENT / "transition.json")),
    }
    save_journal(record)
    return record


def inspect_transition(sso, paths, record):
    images = {}
    for side in ("before", "after"):
        images[side] = {k: private_read(WORK / (k + "." + side)) for k in paths}
        require({k: digest(v) for k, v in images[side].items()} == record["hashes"][side],
                "projection_snapshot_changed")
    current = {}
    intent = record.get("intent", {})
    for name, path in paths.items():
        data, meta = sso.file_snapshot(path)
        if name in MOUNTED:
            require(identities(meta) == record["inode"][name], "projection_mount_identity_changed")
        else:
            require(meta["uid"] == 0 and meta["mode"] == 0o600, "projection_private_target_changed")
        acceptable = data in (images["before"][name], images["after"][name])
        if not acceptable and name in MOUNTED and intent.get("name") == name:
            shot, side = intent.get("snapshot", ""), intent.get("side")
            require(re.fullmatch(name + r"\.write-[0-9a-f]{16}", shot) and side in images,
                    "projection_invalid_write_intent")
            source = private_read(WORK / shot)
            require(digest(source) == intent.get("sha256"), "projection_write_intent_preimage_changed")
            acceptable = sso.intermediate_content_matches(data, source, images[side][name])
        require(acceptable, "projection_unknown_" + name + "_preimage")
        current[name] = data
    return images, current


def switch_files(native, sso, paths, record, side):
    images, data = inspect_transition(sso, paths, record)
    desired = images[side]
    pending = record.get("intent", {}).get("name")
    order = ([pending] if pending else []) + [k for k in paths if k != pending]
    for name in order:
        if data[name] == desired[name]:
            continue
        target = native.owned(paths[name])
        if name in MOUNTED:
            require(len(list(WORK.glob("*.write-*"))) < 48, "projection_journal_limit")
            filename = name + ".write-" + secrets.token_hex(8)
            sso.save_private_snapshot(WORK / filename, data[name])
            record["intent"] = {"name": name, "snapshot": filename,
                                "sha256": digest(data[name]), "side": side}
            save_journal(record)
            mounted_write(target, data[name], desired[name], record["inode"][name])
        else:
            require(private_read(target) == data[name], "projection_private_target_raced")
            update_private(target, desired[name])
    require(inspect_transition(sso, paths, record)[1] == desired, "projection_config_readback_failed")
    record.pop("intent", None)
    save_journal(record)


def module_material(native, runner, synapse, module, candidate, record):
    path = native.owned(MODULE)
    if path.exists():
        current, info = (path.read_bytes(), path.stat())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0
                and stat.S_IMODE(info.st_mode) == 0o644 and current == module,
                "unexpected_installed_projection_module")
    else:
        update_private(path, module, mode=0o644)
    path = native.owned(TOKEN)
    if not path.exists():
        require("token_sha256" not in record, "registered_projection_token_missing")
        with tempfile.NamedTemporaryFile(dir=DATA, prefix=".projection-token-", delete=False) as stream:
            scratch = Path(stream.name)
            try:
                os.fchmod(stream.fileno(), 0o600)
                os.fchown(stream.fileno(), 991, 991)
                stream.write((secrets.token_urlsafe(32) + "\n").encode("ascii"))
                stream.flush()
                os.fsync(stream.fileno())
                os.link(scratch, path, follow_symlinks=False)
            finally:
                scratch.unlink(missing_ok=True)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                and (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) == (991, 991, 0o600),
                "projection_token_permissions")
        token = stream.read(48)
    require(re.fullmatch(rb"[A-Za-z0-9_-]{43}\n?", token)
            and record.get("token_sha256", digest(token)) == digest(token),
            "projection_token_identity_changed")
    record["token_sha256"] = digest(token)
    save_journal(record)
    runner.run("projection_native_import", ["docker", "exec", "--user", "991:991", synapse,
               "python", "-B", "-c", "from data.tavern_account_provision import TavernAccountProvision"],
               timeout=30)
    with tempfile.NamedTemporaryFile(dir=DATA, prefix=".projection-check-", suffix=".yaml", delete=False) as stream:
        scratch = Path(stream.name)
        try:
            os.fchmod(stream.fileno(), 0o600)
            os.fchown(stream.fileno(), 991, 991)
            stream.write(candidate)
            stream.flush()
            runner.run("projection_native_candidate_config", ["docker", "exec", "--user", "991:991",
                       synapse, "python", "-B", "-m", "synapse.config", "-c", "/data/" + scratch.name],
                       timeout=40)
        finally:
            scratch.unlink(missing_ok=True)


def verify_public_closed(runner):
    result = runner.run("projection_public_path_probe", ["curl", "--silent", "--show-error",
                        "--noproxy", "*", "--connect-timeout", "4", "--max-time", "10",
                        "--resolve", "matrix.pingxingxian.space:443:127.0.0.1",
                        "-o", "/dev/null", "-w", "%{http_code} %{content_type}",
                        "--data", "{}", "https://matrix.pingxingxian.space" + ROUTE], timeout=12)
    require(re.fullmatch(r"404 text/html(?:;[^\r\n]*)?", result.stdout.strip()),
            "projection_public_endpoint_not_closed_at_gateway")


def verify_runtime(native, sso, runner, active, protected):
    sso.assert_targets(sso.load_record(), side="after")
    native.preparation_record()
    status = sso.main_login_status(runner)
    require(status["healthy"] and status["main_login_enabled"] and status.get("public_matrix_https"),
            "projection_native_sso_health_failed")
    if active:
        probe = subprocess.run([sys.executable, "-B", str(PROBE_CLI)],
                               input=b'{"subject":"9223372036854775807"}\n', capture_output=True, timeout=10)
        require(probe.returncode == 0 and len(probe.stdout) < 128
                and json.loads(probe.stdout).get("status") in ("missing", "present", "conflict"),
                "projection_private_preview_not_healthy")
    verify_public_closed(runner)
    native.assert_protected(runner, protected)


@contextmanager
def read_operation_lock(native, sso):
    """Share the established write lock without creating a file on read-only checks."""
    path = native.owned(sso.LOCK)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0
                and stat.S_IMODE(info.st_mode) == 0o600, "unsafe_projection_lock")
        fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def run(operation):
    require(os.geteuid() == 0, "root_required")
    native, sso = COMMON["load_release_tools"]()
    lock = read_operation_lock(native, sso) if operation == 'check' else sso.write_operation_lock()
    with lock:
        value = sso.load_record()
        require(value.get("status") == "enabled" and not value.get("write_intent"),
                "projection_main_login_not_stable")
        sso.verify_recovery(value)
        native.verify_renewal_installation()
        runner = native.Runner(360)
        synapse = sso.synapse_container(runner, value)
        protected = native.protected_snapshot(native.containers(runner))
        verify_public_closed(runner)
        paths = {name: sso.TARGETS[name] for name in MOUNTED}
        paths.update(synapse_after=sso.BACKUP / "synapse.after",
                     prepared_after=sso.BACKUP / "prepared.after", receipt=STATE)
        present = native.owned(JOURNAL).exists()
        if not present and operation == "check":
            read_layer(native, sso, value, paths)
            return {"complete": True, "status": "ready_for_reviewed_apply", "synapse_restarted": False}
        work = native.owned(WORK)
        if not present:
            require(operation == "apply", "projection_transition_not_registered")
            require(not native.owned(TOKEN).exists(), "unexpected_unregistered_projection_token")
        work.mkdir(mode=0o700, exist_ok=True)
        info = work.stat()
        require(info.st_uid == 0 and stat.S_IMODE(info.st_mode) == 0o700, "projection_journal_permissions")
        module = source_bytes() if operation == "apply" else None
        record = json.loads(private_read(JOURNAL)) if present else begin(native, sso, value, paths, module)
        require(record["program_sha256"] == value["program_sha256"]
                and record["parent_transition_sha256"] == digest(private_read(PARENT / "transition.json"))
                and (module is None or record["module_sha256"] == digest(module)),
                "projection_release_or_parent_changed")
        images, data = inspect_transition(sso, paths, record)
        if operation == "check":
            return {"complete": True, "status": record["status"], "synapse_restarted": False}
        active = operation == "apply"
        side, terminal = ("after", "active") if active else ("before", "rolled_back")
        if record["status"] == terminal and data == images[side]:
            verify_runtime(native, sso, runner, active, protected)
            return {"complete": True, "status": terminal, "synapse_restarted": False}
        if active:
            module_material(native, runner, synapse["id"], module, images[side]["synapse"], record)
        record["status"] = "switching"
        save_journal(record)
        switch_files(native, sso, paths, record, side)
        sso.restart_synapse(runner, sso.load_record())
        verify_runtime(native, sso, runner, active, protected)
        record["status"] = terminal
        save_journal(record)
        return {"complete": True, "status": terminal, "synapse_restarted": True}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("check", "apply", "rollback"), default="check", nargs="?")
    os.umask(0o077)
    try:
        print(json.dumps(run(parser.parse_args().operation), sort_keys=True))
    except Exception as error:
        message = str(error)
        code = message if re.fullmatch(r"[A-Za-z0-9_:.-]{1,160}", message) else type(error).__name__
        print(json.dumps({"complete": False, "error": code}, sort_keys=True))
        raise SystemExit(1) from None

"""Offline checks for composing the topmost private configuration layer."""

import hashlib
import json
from pathlib import Path
import runpy
import sys
import tempfile
from types import ModuleType, SimpleNamespace as N
import unittest
from unittest.mock import patch

import yaml


repo = Path(__file__).resolve().parents[2]
if sys.platform == "win32":
    with patch.dict(sys.modules, {"fcntl": ModuleType("fcntl")}):
        installer = runpy.run_path(str(repo / "deploy/install-tavern-account-provision.py"))
else:
    installer = runpy.run_path(str(repo / "deploy/install-tavern-account-provision.py"))

append_module = installer["append_module"]
require_parent_receipt = installer["require_parent_receipt"]
PARENT_PROGRAM = hashlib.sha256(b"prior").hexdigest()
CURRENT_PROGRAM = hashlib.sha256(b"current").hexdigest()
PARENT = {"status": "enabled", "after": {"synapse": {"sha256": "baseline"}},
          "program_sha256": PARENT_PROGRAM, "extension_sha256": "old1",
          "native_source_sha256": "old2"}
CURRENT = {**PARENT, "program_sha256": CURRENT_PROGRAM, "extension_sha256": "new1",
           "native_source_sha256": "new2", "previous_program_sha256": PARENT_PROGRAM,
           "recovery_operation_revision": "new-revision"}


def encode(value):
    return json.dumps(value, sort_keys=True).encode()


class ModuleAppendTests(unittest.TestCase):
    def test_preserve_comments_and_unrelated_credentials_at_eof(self):
        source = (b"registration_shared_secret: dummy_not_a_credential\n"
                  b"# keep this header\n"
                  b"modules:\n"
                  b"  - module: data.tavern_invites.TavernInvites\n"
                  b"    config: {storage_dir: sample}\n"
                  b"  - module: data.tavern_flux.TavernFlux\n"
                  b"    config: {keep: value}")
        updated = append_module(source)
        self.assertTrue(updated.startswith(source + b"\n"))
        expected = yaml.safe_load(source)
        expected["modules"].append(installer["MODULE_ENTRY"])
        self.assertEqual(yaml.safe_load(updated), expected)

    def test_only_list_changed_before_another_main_setting(self):
        source = (b"modules:\n"
                  b"- module: data.tavern_invites.TavernInvites\n"
                  b"- module: data.tavern_flux.TavernFlux\n"
                  b"# don't delete comment\n"
                  b"worker_app: null\n")
        updated = append_module(source)
        self.assertEqual(updated.count(b"don't delete comment"), 1)
        self.assertTrue(updated.endswith(b"worker_app: null\n"))
        self.assertEqual(yaml.safe_load(updated)["modules"][-1], installer["MODULE_ENTRY"])
        self.assertIsNone(yaml.safe_load(updated)["worker_app"])

    def test_reject_unknown_modules_order_and_flow_style(self):
        for source in (b"modules: []", b"modules: [{module: data.tavern_invites.TavernInvites},"
                       b" {module: data.tavern_flux.TavernFlux}]",
                       b"modules:\n- module: data.tavern_flux.TavernFlux\n"
                       b"- module: data.tavern_invites.TavernInvites\n"):
            with self.subTest(source=source), self.assertRaises(RuntimeError):
                append_module(source)


class ReceiptTests(unittest.TestCase):
    def test_exact_or_narrow_registered_recovery_upgrade(self):
        require_parent_receipt(encode(PARENT), encode(PARENT), PARENT_PROGRAM, PARENT_PROGRAM)
        require_parent_receipt(encode(PARENT), encode(CURRENT), PARENT_PROGRAM, CURRENT_PROGRAM)

    def test_reject_unrelated_config_status_old_program_and_semantic_only_match(self):
        for altered in ({**CURRENT, "status": "new"},
                        {**CURRENT, "after": {"synapse": {"sha256": "changed"}}},
                        {**CURRENT, "previous_program_sha256": "unknown"},
                        {**CURRENT, "extension_sha256": PARENT["extension_sha256"]}):
            with self.subTest(altered=altered), self.assertRaises(RuntimeError):
                require_parent_receipt(encode(PARENT), encode(altered), PARENT_PROGRAM, CURRENT_PROGRAM)
        with self.assertRaises(RuntimeError):
            require_parent_receipt(encode(PARENT), encode(PARENT) + b"\n", PARENT_PROGRAM, PARENT_PROGRAM)


class TransitionTests(unittest.TestCase):
    def test_switches_and_rolls_back_exact_configuration_and_refuses_drift(self):
        switch = installer["switch_files"]
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            paths = {key: work / key for key in ("synapse", "prepared", "synapse_after", "prepared_after", "receipt")}
            before = {k: ("before " + k).encode() for k in paths}
            after = {k: ("after " + k).encode() for k in paths}
            for side, group in (("before", before), ("after", after)):
                for k, content in group.items():
                    (work / (k + "." + side)).write_bytes(content)
            for k, data in before.items():
                paths[k].write_bytes(data)

            def snapshot(path):
                data = path.read_bytes()
                return data, dict(uid=0, gid=0, mode=0o600, device=1, inode=1)

            native = N(owned=lambda path: path)
            sso = N(file_snapshot=snapshot, save_private_snapshot=lambda path, data: path.write_bytes(data),
                    intermediate_content_matches=lambda *args: False)
            hash_data = lambda data: hashlib.sha256(data).hexdigest()
            journal = {"hashes": {
                side: {k: hash_data(v) for k, v in group.items()}
                for side, group in (("before", before), ("after", after))
            }, "inode": {k: snapshot(paths[k])[1] for k in ("synapse", "prepared")}}
            with patch.dict(switch.__globals__, {
                "WORK": work,
                "save_journal": lambda record: None,
                "private_read": lambda path: path.read_bytes(),
                "mounted_write": lambda path, old, new, inode: (
                    self.assertEqual(path.read_bytes(), old), path.write_bytes(new)),
                "update_private": lambda path, data: path.write_bytes(data),
            }):
                switch(native, sso, paths, journal, "after")
                self.assertEqual({k: p.read_bytes() for k, p in paths.items()}, after)
                switch(native, sso, paths, journal, "before")
                self.assertEqual({k: p.read_bytes() for k, p in paths.items()}, before)
                paths["synapse"].write_bytes(b"unrecognized drift")
                with self.assertRaisesRegex(RuntimeError, "unknown_synapse_preimage"):
                    switch(native, sso, paths, journal, "after")
                self.assertEqual(paths["receipt"].read_bytes(), before["receipt"])


if __name__ == "__main__":
    unittest.main()

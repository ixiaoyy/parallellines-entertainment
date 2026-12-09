"""只测试配置前后像，不连接 Tavern、创建账号或访问运行文件。"""
import json
from pathlib import Path
import runpy
import unittest


SCOPE = runpy.run_path(str(Path(__file__).with_name("element-appearance.py")))
CANDIDATE = SCOPE["element_candidate"]
SOURCE = SCOPE["SOURCE"].read_bytes()


class ElementAppearanceTest(unittest.TestCase):
    def test_verification_changes_only_the_gate(self):
        before = json.loads(SOURCE)
        before["force_verification"] = True
        before["branding"] = {"welcome_background_url": "existing-background"}
        before["additional_native_option"] = False
        after = json.loads(CANDIDATE(json.dumps(before), SOURCE, "verification"))
        self.assertEqual(after, {**before, "force_verification": False})

    def test_verification_requires_explicit_false(self):
        for source in (b"{}", b'{"force_verification": true}', b'{"force_verification": 0}'):
            with self.assertRaisesRegex(RuntimeError, "invalid_optional_verification_source"):
                CANDIDATE(b"{}", source, "verification")

    def test_background_does_not_change_the_active_verification_setting(self):
        expected = json.loads(SOURCE)
        before = {key: value for key, value in expected.items() if key not in {"branding", "force_verification"}}
        self.assertNotIn("force_verification", json.loads(CANDIDATE(json.dumps(before), SOURCE, "background")))
        before["force_verification"] = True
        self.assertEqual(
            json.loads(CANDIDATE(json.dumps(before), SOURCE, "background")),
            {**expected, "force_verification": True},
        )

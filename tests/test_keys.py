"""Keyboard first on desktop (issue #100): the caret waits in the box, and / jumps to it."""
import json
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def run(*args):
    out = subprocess.run(['node', str(ROOT / 'tests/keys_harness.cjs'), *args], capture_output=True, text=True, timeout=30)
    if out.returncode:
        raise AssertionError(out.stderr)
    return json.loads(out.stdout.strip().splitlines()[-1])


@unittest.skipUnless(shutil.which('node'), 'node not installed')
class KeyboardFocus(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.desk, cls.phone, cls.query = run('fine'), run('coarse'), run('fine', 'cats')

    def test_desktop_open_puts_caret_in_box(self):
        self.assertTrue(self.desk['open_focused'])

    def test_phone_open_keeps_keyboard_down(self):
        self.assertFalse(self.phone['open_focused'])
        self.assertFalse(self.phone['front_empty'])

    def test_query_passed_in_keeps_results_first(self):
        self.assertFalse(self.query['open_focused'])

    def test_slash_focuses_and_selects_without_typing(self):
        for r in (self.desk, self.phone):
            self.assertEqual(r['slash'], {'prevented': True, 'focused': True, 'selected': True})

    def test_slash_left_alone_in_fields_with_modifiers_and_viewer(self):
        idle = {'prevented': False, 'focused': False, 'selected': False}
        for k in ('slash_in_field', 'alt_slash', 'ctrl_slash', 'meta_slash', 'other_key', 'slash_viewer_open'):
            self.assertEqual(self.desk[k], idle, k)

    def test_back_to_front_refocuses_only_with_no_search(self):
        self.assertTrue(self.desk['front_empty'])
        self.assertFalse(self.desk['front_with_query'])


if __name__ == '__main__':
    unittest.main()

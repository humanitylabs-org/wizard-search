"""wizard-search#82: full-size images that publishers refuse without a Referer, mislabel, or no longer serve."""
import importlib.util
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('search82', ROOT / 'server.py')
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)

JPEG = b'\xff\xd8\xff\xe0' + b'\x00' * 64
WEBP = b'RIFF\x10\x00\x00\x00WEBPVP8 ' + b'\x00' * 32
THUMB = b'\xff\xd8\xff\xdbthumb'
FULL_URL = 'https://static.example.net/images/poster.jpg'
PAGE_URL = 'https://dubdb.example.com/wiki/Poster'
THUMB_URL = 'https://tse.example.net/th?id=poster'


class FakeOrigin:
    """Stands in for curl(): records each call and answers like a hotlink-protected CDN."""

    def __init__(self, rules):
        self.rules, self.calls = rules, []

    def __call__(self, url, *, socks, timeout=15, binary=False, max_bytes=0, referer=''):
        self.calls.append((url, referer, socks))
        return self.rules(url, referer)


class FetchImageTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.multiple(s, SOCKS='', public_host=lambda url: True)
        self.env.start()

    def tearDown(self):
        self.env.stop()

    def test_refused_without_referer_loads_with_the_result_page(self):
        fake = FakeOrigin(lambda url, ref: (200, 'image/webp', WEBP) if ref == PAGE_URL else (403, 'text/html', b'denied'))
        with patch.object(s, 'curl', fake):
            self.assertEqual(s.fetch_image(FULL_URL, PAGE_URL), ('image/webp', WEBP))
        self.assertEqual(fake.calls[0][1], PAGE_URL)

    def test_403_with_the_page_retries_once_with_the_image_origin(self):
        fake = FakeOrigin(lambda url, ref: (200, 'image/jpeg', JPEG) if ref == 'https://static.example.net/' else (403, 'text/html', b''))
        with patch.object(s, 'curl', fake):
            self.assertEqual(s.fetch_image(FULL_URL, PAGE_URL), ('image/jpeg', JPEG))
        self.assertEqual([c[1] for c in fake.calls], [PAGE_URL, 'https://static.example.net/'])

    def test_no_page_uses_the_image_origin(self):
        fake = FakeOrigin(lambda url, ref: (200, 'image/jpeg', JPEG) if ref else (403, 'text/html', b''))
        with patch.object(s, 'curl', fake):
            self.assertEqual(s.fetch_image(FULL_URL), ('image/jpeg', JPEG))
        self.assertEqual(fake.calls[0][1], 'https://static.example.net/')

    def test_404_is_not_retried(self):
        fake = FakeOrigin(lambda url, ref: (404, 'text/html', b'gone'))
        with patch.object(s, 'curl', fake):
            self.assertIsNone(s.fetch_image(FULL_URL, PAGE_URL))
        self.assertEqual(len(fake.calls), 1)

    def test_image_labelled_octet_stream_is_served_with_its_real_type(self):
        fake = FakeOrigin(lambda url, ref: (200, 'application/octet-stream', JPEG))
        with patch.object(s, 'curl', fake):
            self.assertEqual(s.fetch_image(FULL_URL, PAGE_URL), ('image/jpeg', JPEG))

    def test_html_labelled_octet_stream_is_still_refused(self):
        fake = FakeOrigin(lambda url, ref: (200, 'application/octet-stream', b'<html>nope</html>'))
        with patch.object(s, 'curl', fake):
            self.assertIsNone(s.fetch_image(FULL_URL, PAGE_URL))

    def test_private_hosts_stay_refused(self):
        fake = FakeOrigin(lambda url, ref: (200, 'image/jpeg', JPEG))
        with patch.object(s, 'public_host', lambda url: False), patch.object(s, 'curl', fake):
            self.assertIsNone(s.fetch_image('http://10.0.0.1/x.jpg', PAGE_URL))
        self.assertEqual(fake.calls, [])

    def test_image_fetch_never_follows_redirects(self):
        seen = {}

        class P:
            stdout, returncode = b'\n200 image/jpeg', 0

        def run(args, **kw):
            seen['args'] = args
            return P()
        with patch.object(s.subprocess, 'run', run):
            s.curl(FULL_URL, socks=False, binary=True, referer=PAGE_URL)
        args = seen['args']
        self.assertEqual(args[args.index('-e') + 1], PAGE_URL)
        self.assertEqual(args[len(args) - 1 - args[::-1].index('--max-redirs') + 1], '0')


class ImageRouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.env = patch.multiple(s, SEARXNG_URL='', SOCKS='', PREFIX='', public_host=lambda url: True)
        cls.env.start()
        cls.server = s.ThreadingHTTPServer(('127.0.0.1', 0), s.H)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = 'http://127.0.0.1:' + str(cls.server.server_port)

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.env.stop()

    def get(self, path):
        try:
            r = urllib.request.urlopen(self.base + path, timeout=5)
        except urllib.error.HTTPError as exc:
            r = exc
        with r:
            return r.status, r.headers, r.read()

    def remember(self, iid):
        s.IMG_IDS.put(iid, FULL_URL)
        s.IMG_IDS.put('t' + iid, THUMB_URL)
        s.IMG_IDS.put('p' + iid, PAGE_URL)

    def test_view_and_save_send_the_result_page_as_referer(self):
        iid = 'a' * 20
        self.remember(iid)
        fake = FakeOrigin(lambda url, ref: (200, 'image/webp', WEBP) if ref == PAGE_URL else (403, 'text/html', b''))
        with patch.object(s, 'curl', fake):
            code, headers, body = self.get(f'/img/{iid}.jpg?dl=Dora%20the%20Explorer')
        self.assertEqual((code, body, headers['Content-Type']), (200, WEBP, 'image/webp'))
        self.assertEqual(headers['Content-Disposition'], 'attachment; filename="Dora the Explorer.webp"')

    def test_full_size_refused_falls_back_to_the_thumbnail(self):
        iid = 'b' * 20
        self.remember(iid)
        fake = FakeOrigin(lambda url, ref: (200, 'image/jpeg', THUMB) if url == THUMB_URL else (403, 'text/html', b'denied'))
        with patch.object(s, 'curl', fake):
            code, headers, body = self.get(f'/img/{iid}.jpg')
            self.assertEqual((code, body), (200, THUMB))
            code, headers, body = self.get(f'/img/{iid}.jpg?dl=Dora')
        self.assertEqual((code, body), (200, THUMB))
        self.assertEqual(headers['Content-Disposition'], 'attachment; filename="Dora.jpg"')

    def test_thumbnail_already_shown_is_reused_without_a_fetch(self):
        iid = 'c' * 20
        self.remember(iid)
        s.THUMBS.put(iid, ('image/jpeg', THUMB))
        fake = FakeOrigin(lambda url, ref: (404, 'text/html', b'gone'))
        with patch.object(s, 'curl', fake):
            code, _, body = self.get(f'/img/{iid}.jpg')
        self.assertEqual((code, body), (200, THUMB))
        self.assertTrue(all(c[0] == FULL_URL for c in fake.calls))

    def test_nothing_at_all_is_still_502(self):
        iid = 'd' * 20
        self.remember(iid)
        with patch.object(s, 'curl', FakeOrigin(lambda url, ref: (404, 'text/html', b''))):
            code, _, _ = self.get(f'/img/{iid}.jpg')
        self.assertEqual(code, 502)


if __name__ == '__main__':
    unittest.main()

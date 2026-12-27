"""Verify WebUI destinations and headers without sending any network requests."""
import io
import os
import unittest
import urllib.request
from unittest.mock import patch

from qbittorrent import Client, NoRedirect


class WebUIOriginTest(unittest.TestCase):
    def test_default_and_configured_origin(self):
        for configured, expected in (
            (None, 'http://qbittorrent:8080'),
            ('http://qbittorrent:9122', 'http://qbittorrent:9122'),
            ('HTTPS://Download_Box.service.test/', 'https://download_box.service.test'),
            ('http://192.0.2.12:9122/', 'http://192.0.2.12:9122'),
            ('https://[2001:db8::1]:9443', 'https://[2001:db8::1]:9443'),
        ):
            env = {} if configured is None else {'QBT_URL': configured}
            with self.subTest(configured=configured), patch.dict(os.environ, env, clear=True):
                client = Client('fixture', 'fixture', False)
                login = io.BytesIO(b'Ok.')
                login.status = 200
                replies = [login, io.BytesIO(b'v5.3.0'), io.BytesIO(b'[]')]
                with patch.object(client.http, 'open', side_effect=replies) as send:
                    self.assertEqual(client.call('info'), [])
                requests = [item.args[0] for item in send.call_args_list]
                self.assertEqual([req.full_url for req in requests], [
                    expected + '/api/v2/' + route
                    for route in ('auth/login', 'app/version', 'torrents/info')
                ])
                for req in requests:
                    self.assertEqual(req.get_header('Origin'), expected)
                    self.assertEqual(req.get_header('Referer'), expected + '/')

    def test_invalid_origin_rejected_without_logging_input(self):
        for value in ('', 'qbittorrent:8080', 'ftp://download', 'http://', 'http://:80',
                      'http://user:fixture@download', 'https://download/proxy', 'http://download//',
                      'https://download?key=fixture', 'https://download#fragment', 'https://download?',
                      'http://down\nload', 'http://download:0', 'http://download:65536',
                      'http://download:', 'http://download:abc', 'http://bad..name', 'http://-test',
                      'http://[bad]', 'http://999.0.0.1', 'http://download%2fother'):
            with self.subTest(value=value), patch.dict(os.environ, QBT_URL=value):
                with self.assertRaisesRegex(ValueError, 'QBT_URL') as caught:
                    Client('fixture', 'fixture', False)
                if value:
                    self.assertNotIn(value, str(caught.exception))

    def test_redirects_stay_disabled(self):
        with patch.dict(os.environ, QBT_URL='http://qbittorrent:9122'):
            client = Client('fixture', 'fixture', False)
        handler, = (h for h in client.http.handlers if isinstance(h, urllib.request.HTTPRedirectHandler))
        self.assertIsInstance(handler, NoRedirect)
        self.assertIsNone(handler.redirect_request(None, None, 302, '', {}, 'http://other.test/'))


if __name__ == '__main__':
    unittest.main()

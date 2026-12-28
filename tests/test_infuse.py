"""Infuse callbacks with a disposable media tree, SQLite history and fake WebUI."""
import struct
import unittest
from unittest.mock import patch
from urllib.parse import urlencode, unquote

import downloads as vault
import history
import infuse
import test as fixture


class InfuseTest(unittest.TestCase):
    q = fixture.Test.q
    h = fixture.h
    key = 'ln-tv-123'

    def setUp(self):
        fixture.Test.setUp(self)
        vault.add(dict(uri=fixture.uri, key=self.key))
        self.t.update(infohash_v1=self.h, state='downloading')
        # A ten-minute Matroska header in a nested path with spaces, Cyrillic and '#'.
        data = bytes.fromhex('1A45DFA38018538067FF1549A96687448984') + struct.pack('>f', 600_000)
        f = self.fs[0]
        f.update(progress=1, size=len(data))
        path = vault.ROOT / self.h / f['name']
        path.parent.mkdir(parents=True)
        path.write_bytes(data)
        row = vault.dispatch('files', dict(hash=self.h))
        self.url = vault.LAMPA_ORIGIN + row['files'][0]['url']
        clock = patch('infuse.monotonic', return_value=1000)
        self.now = clock.start()
        self.addCleanup(clock.stop)
        self.addCleanup(infuse.sessions.clear)

    def launch(self, position=0, **changes):
        args = dict(hash=self.h, id=0, rev=0, url=self.url, restart=False, replay=False)
        with vault.LOCK:
            result = infuse.start(dict(args, **changes))
        self.assertTrue(result['ok'])
        self.assertEqual(result['position'], position)
        callback = result['callback']
        self.assertTrue(callback.startswith(vault.LAMPA_ORIGIN + '/_nas/infuse/'))
        return callback.rsplit('/', 1)[1]

    def finish(self, token, position=31, elapsed=31, url=None, error=False):
        self.now.return_value += elapsed
        query = urlencode(dict(errorCode=1) if error else dict(lastPlayedUrl=url or self.url,
                                                              position=position))
        with vault.LOCK:
            return infuse.finish(token, query)

    def test_exit_resume_and_one_use_callback(self):
        token = self.launch()
        self.assertEqual(self.finish(token, position='31.75'), 'saved')
        first = vault.history(self.h)['0']
        self.assertEqual((first['time'], first['duration'], first['percent']), (31, 600, 5))
        self.assertEqual(self.finish(token, position=98), 'expired')
        self.assertEqual(vault.history(self.h)['0'], first)
        resumed = self.launch(position=31, rev=first['rev'])
        self.assertEqual(self.finish(resumed, position=62), 'saved')
        self.assertEqual(vault.history(self.h)['0']['time'], 62)

    def test_seek_during_preview_error_and_expired_return_do_not_start_history(self):
        self.assertEqual(self.finish(self.launch(), position=410, elapsed=29), 'unchanged')
        self.assertEqual(self.finish(self.launch(), error=True), 'error')
        self.assertEqual(self.finish(self.launch(), elapsed=infuse.TTL), 'expired')
        self.assertFalse(vault.history(self.h))

    def test_wrong_file_on_launch_or_return(self):
        with self.assertRaises(vault.Issue):
            self.launch(id=2)
        token = self.launch()
        with self.assertRaises(vault.Issue):
            self.finish(token, url=self.url + '.other')
        self.assertEqual(self.finish(token, error=True), 'error')
        self.assertFalse(vault.history(self.h))

    def test_browser_probe_and_raw_percent_escapes(self):
        token = self.launch()
        with vault.LOCK:
            for query in ('', 'lastPlayedUrl=&position=55', 'position=1&position=2',
                          urlencode(dict(lastPlayedUrl=self.url, position=700))):
                with self.assertRaises(vault.Issue):
                    infuse.finish(token, query)
            self.now.return_value += 30
            result = infuse.finish(token, 'position=61&lastPlayedUrl=' + self.url)
        self.assertEqual(result, 'saved')
        self.assertEqual(vault.history(self.h)['0']['time'], 61)
        resume = self.launch(61, rev=vault.history(self.h)['0']['rev'])
        self.assertEqual(self.finish(resume, position=88, url=unquote(self.url)), 'saved')

    def test_native_torrent_profile_isolation_and_conflict(self):
        history.init_history(vault.DB, 'http://lampa.test')
        url = 'http://ts.test/stream/f.mkv?link='+self.h+'&index=1&play'
        item = dict(card='tv_123', season=1, episode=2)
        native = dict(timeline='71', item=item, url=url, history=dict(name='Series', source='tmdb'))
        self.assertEqual(self.finish(self.launch(**native), url=url, elapsed=4), 'unchanged')
        self.assertFalse(history.home_sync(vault.DB, dict(since=0, changes=[]))['items'])
        token = self.launch(**native)
        self.assertEqual(self.finish(token, url=url, position=125), 'saved')
        rev, point = history.home_point(vault.DB, 'time:71')
        self.assertEqual(point['time'], 125)
        self.assertEqual(point['episode'], 2)
        self.assertEqual(history.home_point(vault.DB,'history:123:tv')[1]['name'], 'Series')
        with self.assertRaises(vault.Issue):
            self.launch(**dict(native, item=dict(item, episode=5)))
        token = self.launch(position=125, **native)
        with patch('history.time.time_ns', return_value=(point['updated']+1000)*1000000):
            history.home_sync(vault.DB, dict(since=0, changes=[dict(key='time:71', at=point['updated']+1,
                              value=dict(item, time=330, percent=33, duration=1000))]))
        with self.assertRaises(vault.Issue):
            self.finish(token, url=url, position=270)
        self.assertEqual(history.home_point(vault.DB, 'time:71')[1]['time'], 330)
        self.assertFalse(vault.history(self.h))

    def test_late_exit_respects_another_player_and_manual_reset(self):
        token = self.launch()
        point = vault.dispatch('progress', dict(hash=self.h, id=0, rev=0, action='save',
                               time=260, duration=600, percent=43, report=dict(source='timeline', session=12)))
        with self.assertRaises(vault.Issue):
            self.finish(token)
        self.assertEqual(vault.history(self.h)['0'], point)
        token = self.launch(position=260, rev=point['rev'])
        reset = vault.dispatch('progress', dict(hash=self.h, id=0, rev=point['rev'], action='reset',
                                               time=0, duration=0, percent=0))
        with self.assertRaises(vault.Issue):
            self.finish(token, position=320)
        self.assertEqual(vault.history(self.h)['0'], reset)

    def test_replay_does_not_replace_finished_episode(self):
        self.assertEqual(self.finish(self.launch(), position=570), 'saved')
        watched = vault.history(self.h)['0']
        self.assertEqual(watched['percent'], 95)
        replay = self.launch(rev=watched['rev'], replay=True)
        self.assertEqual(self.finish(replay), 'unchanged')
        self.assertEqual(vault.history(self.h)['0'], watched)

    @patch.multiple(vault, TORRSERVER_MODE='custom', TORRSERVER_URL='http://media.test:8090')
    def test_torrserver_return_requires_grant_for_same_session(self):
        f = self.fs[1]
        request = dict(hash=self.h, id=2, key=self.key, name=f['name'], size=f['size'], session=23)
        proof = vault.dispatch('online', request)['proof']
        url = vault.TORRSERVER_URL + '/stream/episode.mkv?link=' + self.h + '&index=1&play'
        with self.assertRaises(vault.Issue):
            token = self.launch(id=2, url=url, online=dict(session=24, proof=proof))
            self.finish(token, url=url)
        self.assertFalse(vault.history(self.h))
        token = self.launch(id=2, url=url, online=dict(session=23, proof=proof))
        self.assertEqual(self.finish(token, url=url), 'saved')
        self.assertEqual(vault.history(self.h)['2']['time'], 31)


if __name__ == '__main__':
    unittest.main()

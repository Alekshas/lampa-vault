"""Use the disposable WebUI fixture and a fresh SQLite volume. No network traffic."""
from contextlib import closing
import json
import sqlite3
import unittest
from unittest.mock import patch

import archives
import downloads as vault
import test as fixture


class SavedSourceTest(unittest.TestCase):
    q = fixture.Test.q
    key = 'ln-tv-123'
    h = fixture.h

    def setUp(self):
        fixture.Test.setUp(self)
        vault.add(dict(uri=fixture.uri, key=self.key))
        self.t.update(magnet_uri=fixture.uri, added_on=123)
        self.fs[0]['name'] = 'S02E04.mkv'
        self.fs[1].update(name='След.3589.mkv', priority=0)
        self.fs[2]['name'] = 'S02E04.srt'
        self.first = dict(id=0, name=self.fs[0]['name'], size=6)
        self.second = dict(id=2, name=self.fs[1]['name'], size=6)
        self.start = dict(archive=self.h, pick=True, key=self.key, restore=self.first)
        self.request = dict(self.first, hash=self.h, key=self.key, session=39)
        self.point = vault.store.save(vault.DB, self.h, 0, 0,
                                      dict(action='save', time=728, duration=1440, percent=51),
                                      None, False, 'fixture')
        vault.dispatch('season', dict(hash=self.h, season=2))

    def remove(self):
        review = vault.dispatch('review', dict(scope='card', hashes=[self.h], key=self.key))
        self.assertNotIn('magnet:', json.dumps(review))
        return vault.dispatch('delete', dict(token=review['token'], confirm=True))

    def test_persistent_archive_keeps_legacy_identity_but_never_counts_as_download(self):
        self.remove()
        vault.init_history()
        library = vault.dispatch('list', {})
        self.assertEqual((library['items'], library['pendingBytes']), ([], 0))
        self.assertNotIn('tracker.test', json.dumps(library))
        task, = library['archives']
        self.assertEqual((task['key'], task['hash'], task['season']), (self.key, self.h, 2))
        self.assertEqual((task['addedOn'], task['size'], task['ready'], task['total']), (123, 0, 0, 2))
        self.assertTrue(task['archived'] and task['restorable'])
        self.assertEqual(task['history']['0'], self.point)
        self.assertEqual([x['id'] for x in task['tracks']], [0, 2])
        self.assertTrue(all(x['online'] and not x['ready'] for x in task['tracks']))
        details = vault.dispatch('files', dict(hash=self.h))
        self.assertEqual(details['history'], task['history'])
        self.assertTrue(all(x['online'] and not x['url'] for x in details['files']))
        self.assertEqual(vault.dispatch('list', dict(scope=self.key))['archives'][0]['historyRev'],
                         self.point['rev'])
        self.assertFalse(vault.dispatch('list', dict(scope='ln-tv-999'))['archives'])
        self.assertFalse(vault.dispatch('list', dict(scope='', hash=self.h))['existing'])
        with closing(sqlite3.connect(vault.DB)) as db:
            row, = db.execute('SELECT * FROM saved_sources')
            self.assertNotIn('tracker.test', str(row))
            self.assertNotIn('magnet:', str(row))
        for route in ('review', 'resume', 'season', 'choose'):
            with self.assertRaises(vault.Issue):
                vault.dispatch(route, dict(key=self.key, hashes=[self.h], hash=self.h))

    def test_stream_and_mark_exact_file_only(self):
        self.remove()
        self.calls.clear()
        for change in (dict(self.second, name='wrong'), dict(size=7), dict(key='ln-tv-555')):
            with self.assertRaises(vault.Issue):
                vault.dispatch('online', dict(self.request, **change))
        grant = vault.dispatch('online', self.request)
        self.assertEqual(grant['link'], 'magnet:?xt=urn:btih:' + self.h)
        self.assertEqual(grant['history']['0'], self.point)
        report = dict(source='handler', session=39, online=grant['proof'])
        data = dict(hash=self.h, id=0, action='save', rev=self.point['rev'],
                    time=810, duration=1440, percent=56, report=report)
        for change in (dict(id=2), dict(report=None), dict(report=dict(report, session=40))):
            with self.assertRaises(vault.Issue):
                vault.dispatch('progress', dict(data, **change))
        saved = vault.dispatch('progress', data)
        self.assertEqual(saved, vault.dispatch('online', self.request)['history']['0'])
        done = vault.dispatch('progress', dict(data, action='done', report=None, percent=100,
                                               time=1440, rev=saved['rev']))
        self.assertEqual(done['percent'], 100)
        with self.assertRaises(vault.Issue):
            vault.dispatch('progress', data)
        self.assertTrue(all(fields is None for method, fields in self.calls))

    def test_private_or_unknown_sources_are_history_only(self):
        for props in (dict(private=True), dict(is_private=True), dict(private=False, is_private=True), {}):
            with self.subTest(props=props), patch.object(self, 'properties', props, create=True):
                self.assertFalse(vault.public_btih(self.t))
        with patch.dict(self.t, infohash_v1=''):
            self.assertFalse(vault.public_btih(self.t))
        self.properties = dict(private=True)
        self.remove()
        archived, = vault.dispatch('list', {})['archives']
        self.assertFalse(archived['restorable'] or any(f['online'] for f in archived['tracks']))
        self.assertEqual(archived['history']['0'], self.point)
        for route, data in [('online', self.request), ('add', self.start)]:
            with self.assertRaises(vault.Issue):
                vault.dispatch(route, data)

    def test_storage_failure_prevents_delete_and_preview_does_not_restore(self):
        with patch.object(archives, 'remember', side_effect=sqlite3.OperationalError('read-only')):
            with self.assertRaises(sqlite3.Error):
                self.remove()
        self.assertFalse(any(k == 'delete' for k, _ in self.calls))
        self.assertEqual(vault.history(self.h)['0'], self.point)
        self.remove()
        with patch.object(vault, 'PREVIEW', True):
            self.assertFalse(vault.dispatch('files', dict(hash=self.h))['restorable'])
            with self.assertRaises(vault.Issue):
                vault.dispatch('add', self.start)
        with patch.object(vault, 'TORRSERVER_MODE', 'off'):
            self.assertFalse(vault.dispatch('files', dict(hash=self.h))['files'][0]['online'])
            with self.assertRaises(vault.Issue):
                vault.dispatch('online', self.request)

    def test_restore_one_rejects_mismatches_and_keeps_other_files_playable(self):
        self.remove()
        for change in (dict(uri=fixture.uri), dict(blob='ignored'), dict(pick=False),
                       dict(key='ln-tv-124'), dict(restore=dict(self.first, size=7))):
            with self.assertRaises(vault.Issue):
                vault.dispatch('add', dict(self.start, **change))
        ticket = vault.dispatch('add', self.start)
        self.assertEqual(self.addargs['urls'], 'magnet:?xt=urn:btih:' + self.h)
        self.assertEqual(self.addargs['stopCondition'], 'MetadataReceived')
        self.t['infohash_v1'] = self.h
        self.assertTrue(vault.dispatch('files', dict(hash=self.h))['archived'])
        self.assertTrue(vault.dispatch('files', ticket)['pick'])
        query = dict(hash=self.h, ids=[0], restore=self.first, selection=ticket['selection'])
        for change in (dict(restore=None), dict(restore=self.second, ids=[2]), dict(ids=[0, 2])):
            with self.assertRaises(vault.Issue):
                vault.dispatch('choose', dict(query, **change))
        with patch.dict(self.fs[1], name='Changed.mkv'), self.assertRaises(vault.Issue):
            vault.dispatch('choose', query)
        self.assertFalse(any(k in ('start', 'filePrio') for k, _ in self.calls))
        vault.dispatch('choose', query)
        self.assertEqual([f['priority'] for f in self.fs], [1, 0, 0])
        library = vault.dispatch('list', {})
        self.assertFalse(library['archives'])
        row, = library['items']
        self.assertEqual(row['history']['0'], self.point)
        self.assertTrue(row['extras'][0]['online'])
        detail = vault.dispatch('files', dict(hash=self.h))
        self.assertTrue(detail['files'][1]['archived'])
        stream = vault.dispatch('online', dict(self.request, **self.second))
        self.assertTrue(stream['proof'])
        vault.dispatch('choose', dict(hash=self.h, ids=[2], restore=self.second))
        self.assertEqual([f['priority'] for f in self.fs], [1, 1, 0])

    def test_cancel_restore_is_non_destructive(self):
        self.remove()
        ticket = vault.dispatch('add', self.start)
        vault.dispatch('discard', dict(ticket, confirm=True))
        self.assertEqual(vault.dispatch('files', dict(hash=self.h))['history']['0'], self.point)
        self.assertEqual([d['deleteFiles'] for k, d in self.calls if k == 'delete'], ['true', 'false'])

    def test_changed_manifest_during_selection_cannot_start(self):
        self.remove()
        ticket = vault.dispatch('add', self.start)
        def mutate(route, fields=None):
            if route == 'filePrio':
                self.fs[0]['name'] = 'renamed.mkv'
            return self.q(route, fields)
        with patch.object(vault, 'q', mutate), self.assertRaises(vault.Issue):
            vault.dispatch('choose', dict(ticket, ids=[0], restore=self.first))
        self.assertFalse(any(k in ('start', 'removeTags') for k, _ in self.calls))
        self.assertEqual(vault.dispatch('files', dict(hash=self.h))['history']['0'], self.point)

    def test_movie_after_removal_keeps_its_position_and_only_one_source(self):
        self.t['tags'] = self.t['tags'].replace(self.key, 'ln-movie-123')
        self.key = 'ln-movie-123'
        self.fs[1]['name'] = 'External.ac3'
        self.remove()
        row, = vault.dispatch('list', {})['archives']
        self.assertEqual((row['total'], row['key']), (1, self.key))
        self.assertEqual(vault.dispatch('online', dict(self.request, key=self.key))['history']['0'],
                         self.point)


if __name__ == '__main__':
    unittest.main()

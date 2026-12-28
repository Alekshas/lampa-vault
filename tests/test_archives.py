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
        self.calls.clear()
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

    def archived_release(self):
        self.remove()
        self.calls.clear()
        row = vault.dispatch('files', dict(hash=self.h))
        return dict(archive=self.h, pick=True, key=self.key, sourceRev=row['sourceRev'])

    def test_preference_follows_exact_local_source_without_changing_history(self):
        target = vault.ROOT / self.h / self.first['name']
        target.parent.mkdir(exist_ok=True)
        target.write_bytes(b'123456')
        self.fs[0]['progress'] = 1
        data = dict(self.first, hash=self.h, key=self.key, season=2, quality='2160p')
        before = vault.dispatch('files', dict(hash=self.h))
        with patch.object(vault, 'TORRSERVER_MODE', 'off'):
            self.assertEqual(vault.dispatch('prefer', data), dict(ok=True))
        vault.init_history()
        expected = [dict(season=2, quality='2160p')]
        after = vault.dispatch('files', dict(hash=self.h))
        for field in ('history','historyRev','season','lastWatched','sourceRev'):
            self.assertEqual(after.get(field), before.get(field))
        self.assertEqual(after['preferredSeasons'], expected)
        for query in ({}, dict(scope=self.key)):
            row, = vault.dispatch('list', query)['items']
            self.assertEqual(row['preferredSeasons'], expected)
            self.assertNotIn('_preferences', row)
        self.assertFalse(any(fields for _, fields in self.calls))
        self.remove()
        self.assertEqual(vault.dispatch('files', dict(hash=self.h))['preferredSeasons'], expected)
        self.assertEqual(vault.history(self.h)['0'], self.point)

    def test_preference_rejects_stale_unavailable_and_hidden_files(self):
        data = dict(self.first, hash=self.h, key=self.key, season=2, quality='720p')
        for change in (dict(id=False), dict(size=6.0), dict(size=7), dict(name='other.mkv'), self.second,
                       dict(id=3, name=self.fs[2]['name']), dict(key='ln-tv-124'), dict(key='ln-movie-123'),
                       dict(season=True), dict(season=0), dict(season=1000), dict(quality='4K'), dict(quality=[])):
            with self.subTest(change=change):
                self.assertRaises(vault.Issue, vault.dispatch, 'prefer', dict(data, **change))
        with patch.object(vault, 'PREVIEW', True):
            self.assertRaises(vault.Issue, vault.dispatch, 'prefer', data)
        with patch.dict(self.t, tags=self.t['tags']+','+vault.PICK):
            self.assertRaises(vault.Issue, vault.dispatch, 'prefer', data)
        with patch.dict(self.t, state='stoppedDL'):
            self.assertRaises(vault.Issue, vault.dispatch, 'prefer', data)
        with patch.object(self, 'properties', dict(private=True), create=True):
            self.assertRaises(vault.Issue, vault.dispatch, 'prefer', data)
        self.assertNotIn('preferredSeasons', vault.dispatch('files', dict(hash=self.h)))
        self.assertTrue(vault.dispatch('online', self.request)['proof'])
        self.assertTrue(vault.dispatch('prefer', data)['ok'])
        release = self.archived_release()
        vault.dispatch('unlink', dict(hash=self.h, key=self.key, sourceRev=release['sourceRev'], confirm=True, ids=[0]))
        self.assertRaises(vault.Issue, vault.dispatch, 'prefer', data)
        self.assertEqual(vault.history(self.h)['0'], self.point)

    def test_preference_upgrade_preserves_existing_snapshot_on_schema_three(self):
        from start import preserve_history
        with closing(sqlite3.connect(vault.DB)) as db, db:
            db.execute('DROP TABLE preferred_sources')
        preserve_history(vault.DB)
        preserve_history(vault.DB)
        vault.init_history()
        preserve_history(vault.DB)
        copies = list(vault.DB.parent.glob('*.before-schema-*.sqlite3'))
        self.assertEqual(len(copies), 2)
        for copy in copies:
            self.assertEqual(vault.store.history(copy, self.h)['0'], self.point)
            with closing(sqlite3.connect(copy)) as db:
                self.assertTrue(vault.store.migration_pending(db))
        self.assertEqual(vault.history(self.h)['0'], self.point)
        with closing(sqlite3.connect(vault.DB)) as db:
            self.assertFalse(vault.store.migration_pending(db))
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 3)

    def test_unlink_requires_current_archive_and_never_touches_qbt_or_positions(self):
        release = self.archived_release()
        request = dict(hash=self.h, key=self.key, sourceRev=release['sourceRev'], confirm=True, ids=[0])
        for change in (dict(confirm=1), dict(key='ln-tv-124'), dict(sourceRev=True),
                       dict(sourceRev=request['sourceRev']+1), dict(ids=[False]), dict(ids=[0,0]),
                       dict(ids=[1]), dict(ids=[]), dict(ids=[0,2]), dict(extra=True)):
            self.assertRaises(vault.Issue, vault.dispatch, 'unlink', dict(request, **change))
        with patch.object(vault, 'PREVIEW', True):
            self.assertRaises(vault.Issue, vault.dispatch, 'unlink', request)
        with patch.object(vault, 'get', return_value={'hash':self.h}):
            self.assertRaises(vault.Issue, vault.dispatch, 'unlink', request)
        vault.dispatch('unlink', request)
        vault.init_history()
        row, = vault.dispatch('list', {})['archives']
        self.assertEqual([f['id'] for f in row['tracks']], [2])
        self.assertEqual([f['id'] for f in archives.find(vault.DB,self.h)['videos']], [0,2])
        self.assertNotIn('hidden', row)
        self.assertGreater(row['sourceRev'], request['sourceRev'])
        for route, data in [('unlink',request), ('online',self.request), ('add',self.start), ('add',release)]:
            self.assertRaises(vault.Issue, vault.dispatch, route, data)
        vault.dispatch('unlink',dict(request, sourceRev=row['sourceRev'], ids=None))
        for query in ({}, dict(scope=self.key)):
            self.assertFalse(vault.dispatch('list',query)['archives'])
        with patch.object(vault,'q',side_effect=vault.Unavailable('offline')):
            self.assertFalse(vault.dispatch('list',{})['archives'])
        self.assertRaises(vault.Issue, vault.dispatch, 'files', dict(hash=self.h))
        self.assertEqual(vault.history(self.h)['0'], self.point)
        self.assertFalse(any(fields for _,fields in self.calls))

    def test_partial_unlink_preserves_manifest_and_skipped_season_stays_hidden(self):
        release = self.archived_release()
        vault.dispatch('unlink',dict(hash=self.h,key=self.key,confirm=True,ids=[2],sourceRev=release['sourceRev']))
        ticket = vault.dispatch('add', self.start)
        self.t['infohash_v1'] = self.h
        vault.dispatch('choose',dict(ticket,ids=[0],restore=self.first))
        current = vault.dispatch('files',dict(hash=self.h))
        self.assertFalse(any(f.get('archived') for f in current['files']))
        self.assertEqual(current['history']['0'],self.point)
        self.remove()
        self.assertEqual([f['id'] for f in vault.dispatch('files',dict(hash=self.h))['files']], [0])

    def test_unlink_does_not_interrupt_an_authorized_player_save(self):
        release = self.archived_release()
        grant = vault.dispatch('online', self.request)
        vault.dispatch('unlink',dict(hash=self.h,key=self.key,confirm=True,ids=None,sourceRev=release['sourceRev']))
        self.assertRaises(vault.Issue, vault.dispatch, 'online', self.request)
        report = dict(source='handler',session=39,online=grant['proof'])
        vault.dispatch('progress',dict(hash=self.h,id=0,rev=self.point['rev'],action='save',
                                     time=810,duration=1440,percent=56,report=report))
        self.assertEqual(vault.history(self.h)['0']['time'],810)
        self.assertFalse(vault.dispatch('list',{})['archives'])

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

    def test_stream_return_after_restart_requires_current_identity_and_revision(self):
        self.remove()
        grant = vault.dispatch('online', self.request)
        data = dict(hash=self.h,id=0,action='save',rev=self.point['rev'],time=900,duration=1440,
                    percent=62,report=dict(source='timeline',session=39,online=grant['proof']))
        with patch.object(vault,'KEY',b'restarted'):
            vault.init_history()
            saved = vault.dispatch('progress',data)
            self.assertEqual(saved['time'],900)
            with self.assertRaises(vault.Issue):
                vault.dispatch('progress',dict(data,time=640))
            with self.assertRaises(vault.Issue):
                vault.dispatch('progress',dict(data,id=2,rev=0))
            with closing(sqlite3.connect(vault.DB)) as db,db:
                db.execute('UPDATE stream_grants SET expires=0')
            with self.assertRaises(vault.Issue):
                vault.dispatch('progress',dict(data,rev=saved['rev'],time=950))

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
        release = dict(archive=self.h, pick=True, key=self.key, sourceRev=archived['sourceRev'])
        for route, data in [('online', self.request), ('add', self.start), ('add', release)]:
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
        vault.dispatch('choose', dict(hash=self.h, ids=[2], restore=self.second,
                                     opened=detail['opened'], choice=detail['choice']))
        self.assertEqual([f['priority'] for f in self.fs], [1, 1, 0])

    def test_cancel_restore_is_non_destructive(self):
        self.remove()
        ticket = vault.dispatch('add', self.start)
        vault.dispatch('discard', dict(ticket, confirm=True))
        self.assertEqual(vault.dispatch('files', dict(hash=self.h))['history']['0'], self.point)
        self.assertEqual([d['deleteFiles'] for k, d in self.calls if k == 'delete'], ['true', 'false'])

    def test_release_picker_is_bound_to_the_source_and_does_not_take_over_downloads(self):
        release = self.archived_release()
        for change in (dict(sourceRev=True), dict(sourceRev=release['sourceRev']+1), dict(pick=False),
                       dict(key='ln-tv-124'), dict(restore=self.first), dict(uri=fixture.uri),
                       dict(blob='ignored'), dict(allFiles=True)):
            self.assertRaises(vault.Issue, vault.dispatch, 'add', dict(release, **change))
        self.assertFalse(any(fields for _,fields in self.calls))
        ticket = vault.dispatch('add', release)
        self.assertEqual(self.addargs['urls'], 'magnet:?xt=urn:btih:' + self.h)
        self.assertEqual(self.addargs['stopCondition'], 'MetadataReceived')
        self.t['infohash_v1'] = self.h
        self.calls.clear()
        for duplicate in (release, self.start, dict(uri=fixture.uri, key=self.key, pick=True)):
            self.assertRaises(vault.Issue, vault.dispatch, 'add', duplicate)
        self.assertTrue(vault.dispatch('files', ticket)['pick'])
        with patch.dict(self.t, tags=vault.TAG+','+self.key):
            self.assertRaises(vault.Issue, vault.dispatch, 'add', release)
        with patch.dict(self.fs[1], name='changed.mkv'):
            self.assertRaises(vault.Issue, vault.dispatch, 'choose', dict(ticket, allFiles=True))
        with patch.object(self, 'properties', dict(private=True), create=True):
            self.assertRaises(vault.Issue, vault.dispatch, 'choose', dict(ticket, ids=[2]))
        with closing(sqlite3.connect(vault.DB)) as db,db:
            db.execute('UPDATE saved_sources SET version=version+1')
        for choice in (dict(ids=[2]), dict(allFiles=True)):
            self.assertRaises(vault.Issue, vault.dispatch, 'choose', dict(ticket, **choice))
        self.assertFalse(any(fields for _,fields in self.calls))
        vault.dispatch('discard', dict(ticket, confirm=True))
        self.assertFalse(self.t)
        self.assertEqual(vault.dispatch('files', dict(hash=self.h))['history']['0'], self.point)
        self.assertEqual([d['deleteFiles'] for k,d in self.calls if k == 'delete'], ['false'])

    def test_release_size_counts_hidden_files_and_allows_switching_to_a_subset(self):
        release = self.archived_release()
        self.fs.append(dict(index=5,priority=1,progress=0,name='readme.txt',size=7))
        ticket = vault.dispatch('add', release)
        self.t['infohash_v1'] = self.h
        row = vault.dispatch('files', ticket)
        self.assertEqual((row['fullSize'], row['fileCount'], len(row['files'])), (25, 4, 3))
        self.assertEqual(vault.dispatch('files', dict(hash=self.h))['sourceRev'], release['sourceRev'])
        with patch.object(vault, 'disk_free', return_value=18):
            result = vault.dispatch('choose', dict(ticket, allFiles=True))
            self.assertTrue(result['pick'])
            self.assertIn('7 Б', result['notice'])
            self.assertFalse(any(k in ('start','removeTags','filePrio') for k,_ in self.calls))
            vault.dispatch('choose', dict(ticket, ids=[2]))
        self.assertEqual([f['priority'] for f in self.fs], [0,1,0,0])
        self.assertEqual(vault.history(self.h)['0'], self.point)
        self.assertEqual(self.t['state'], 'downloading')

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


class CaptureTest(unittest.TestCase):
    q = fixture.Test.q
    h = fixture.h
    key = 'ln-tv-123'

    def setUp(self):
        fixture.Test.setUp(self)
        sync = patch.object(vault, 'SYNC_ORIGIN', 'http://lampa.test')
        sync.start()
        self.addCleanup(sync.stop)
        self.pick = dict(hash=self.h, key=self.key, id=1, name='series/S01E01.mkv', size=6, season=1, episode=1)

    def test_preferred_archive_is_unique_per_season_and_survives_offline(self):
        second = dict(self.pick, name='series/S02E01.mkv', id=2, season=2)
        other = dict(self.pick, hash='d'*40)
        for file in (second, self.pick, other):
            vault.dispatch('source', file)

        def choose(file, quality):
            vault.dispatch('prefer', dict(hash=file['hash'], key=file['key'], id=file['id']-1,
                                         name=file['name'], size=6, season=file['season'], quality=quality))
        choose(second, '1080p')
        choose(self.pick, '')
        expected = [dict(season=1, quality=''), dict(season=2, quality='1080p')]
        self.assertEqual(vault.dispatch('files',dict(hash=self.h))['preferredSeasons'], expected)
        with patch.object(vault, 'q', side_effect=vault.Unavailable('offline')):
            choose(other, '720p')
            self.assertEqual(vault.dispatch('files',dict(hash=self.h))['preferredSeasons'], expected[1:])
            self.assertEqual(len(vault.dispatch('list',dict(scope=self.key))['archives']), 2)
        for query in ({}, dict(scope=self.key)):
            rows = {r['hash']:r for r in vault.dispatch('list',query)['archives']}
            self.assertEqual(rows[self.h]['preferredSeasons'], expected[1:])
            self.assertEqual(rows[other['hash']]['preferredSeasons'], [dict(season=1, quality='720p')])
        self.assertFalse(vault.history(self.h))
        self.assertFalse(any(fields for _, fields in self.calls))

    def test_archive_revision_changes_even_without_new_progress(self):
        def revision():
            return vault.dispatch('list', dict(scope=self.key))['archives'][0]['sourceRev']
        vault.dispatch('source', self.pick)
        first = revision()
        vault.dispatch('source', dict(self.pick, id=2, name='series/S01E02.mkv', episode=2))
        self.assertGreater(revision(), first)
        self.assertEqual(vault.dispatch('files', dict(hash=self.h))['sourceRev'], revision())
        self.assertFalse(vault.history(self.h))

    def test_automatic_import_cannot_restore_an_unlinked_source(self):
        second = dict(self.pick, name='series/S02E01.mkv', id=2, season=2)
        for entry in (self.pick, second):
            vault.dispatch('source',entry)
        before = vault.dispatch('files',dict(hash=self.h))
        vault.dispatch('unlink',dict(hash=self.h,key=self.key,confirm=True,ids=None,sourceRev=before['sourceRev']))
        vault.dispatch('source',dict(hash=self.h,key=self.key,title='Series',addedOn=555,
                         files=[{k:v for k,v in entry.items() if k not in ('key','hash')} for entry in (self.pick,second)]))
        self.assertFalse(vault.dispatch('list',{})['archives'])
        vault.dispatch('source',second)
        restored = vault.dispatch('files',dict(hash=self.h))
        self.assertEqual([f['season'] for f in restored['files']], [2])

    def test_damaged_row_is_quarantined_not_overwritten(self):
        vault.dispatch('source',self.pick)
        bad = 'a'*40
        with closing(sqlite3.connect(vault.DB)) as db,db:
            db.execute("INSERT INTO saved_sources(torrent,item,name,reusable,manifest,added,removed) "
                       "VALUES(?,?,?,1,?,1,2)",(bad,self.key,'bad','[{"id":0}]'))
        rows = vault.dispatch('list',{})['archives']
        self.assertEqual([r['hash'] for r in rows],[self.h])
        for route,payload in [('files',dict(hash=bad)),('source',dict(self.pick,hash=bad))]:
            with self.assertRaisesRegex(vault.Issue,'Повреждена'):
                vault.dispatch(route,payload)
        with closing(sqlite3.connect(vault.DB)) as db:
            self.assertEqual(db.execute('SELECT manifest FROM saved_sources WHERE torrent=?',(bad,)).fetchone()[0],
                             '[{"id":0}]')

    def test_offline_mirror_never_confirms_removal_or_allows_local_playback(self):
        vault.add(dict(uri=fixture.uri,key=self.key))
        self.t.update(magnet_uri=fixture.uri,added_on=123)
        vault.dispatch('list',{})
        with patch.object(vault,'q',side_effect=vault.Unavailable('offline')):
            row,=vault.dispatch('list',{})['archives']
            self.assertTrue(row['qbtOffline'])
            detail=vault.dispatch('files',dict(hash=self.h))
            self.assertTrue(detail['qbtOffline'] and all(not f['url'] for f in detail['files']))
            item=archives.identity(detail['files'][0])
            self.assertTrue(vault.dispatch('online',dict(item,hash=self.h,key=self.key,session=2))['proof'])
            with self.assertRaises(vault.Unavailable):
                vault.dispatch('resume',dict(hash=self.h))
        self.assertFalse(archives.find(vault.DB,self.h)['archivedAt'])
        self.t={}
        vault.dispatch('list',{})
        self.assertGreater(archives.find(vault.DB,self.h)['archivedAt'],0)

    def test_unverified_source_is_rechecked_and_unsafe_title_stays_out_of_archive(self):
        vault.add(dict(uri=fixture.uri,key=self.key))
        self.t.update(magnet_uri=fixture.uri, name='Test?token=redacted')
        self.properties={}
        self.assertFalse(vault.dispatch('files',dict(hash=self.h))['sourceReplay'])
        self.properties=dict(private=False)
        self.assertTrue(vault.dispatch('files',dict(hash=self.h))['sourceReplay'])
        review=vault.dispatch('review', dict(key=self.key,hashes=[self.h]))
        vault.dispatch('delete',dict(token=review['token'],confirm=True))
        self.assertNotIn('?token',str(archives.find(vault.DB,self.h)))
        self.assertTrue(archives.valid_name('Test? (2026)',512))

    def test_external_source_does_not_make_a_download_or_invent_progress(self):
        source = lambda d: vault.dispatch('source', d)
        self.assertEqual(source(self.pick), dict(ok=True, files=1))
        self.assertEqual(source(dict(self.pick, id=5, name='extra.mkv', episode=2)),dict(ok=True,files=2))
        self.assertEqual(vault.history(self.h), {})
        self.assertFalse(any(f for _,f in self.calls))
        vault.init_history()
        result = vault.dispatch('list',{})
        self.assertFalse(result['items'])
        row, = result['archives']
        self.assertTrue(row['torrserverArchive'])
        self.assertEqual([f['id'] for f in row['tracks']],[0,4])
        first = row['tracks'][0]
        self.assertEqual((first['season'],first['episode']),(1,1))
        self.assertTrue(first['lastUsed'] > 0)
        self.assertTrue(vault.dispatch('online',dict(self.pick,id=0,session=3))['proof'])
        for bad in (dict(id=1,name='other.mkv'),dict(key='ln-tv-333'),dict(key='ln-movie-12'),
                    dict(id=False),dict(id=0),dict(name='../a.mp4'),dict(name='https://test/movie.mkv'),
                    dict(size=-1),dict(episode=0),dict(url='bad'),dict(name='script.js')):
            self.assertRaises(vault.Issue,source,dict(self.pick,**bad))
        with patch.object(vault,'PREVIEW',True):
            self.assertRaises(vault.Issue,source,self.pick)
        with patch.object(vault,'SYNC_ORIGIN',''):
            self.assertRaises(vault.Issue,source,self.pick)

    def test_import_merge_is_repeatable_and_keeps_real_selection(self):
        d = dict(hash=self.h,key=self.key,title='Show',addedOn=123,files=[])
        vault.dispatch('source',d)
        self.assertFalse(vault.dispatch('files',dict(hash=self.h))['files'])
        d['files'] = [dict(id=1,name=self.pick['name'],size=6), dict(id=3,name='S01E03.mkv',size=8)]
        vault.dispatch('source',d)
        self.assertNotIn('lastUsed',archives.find(vault.DB,self.h)['videos'][0])
        vault.dispatch('source',self.pick)
        before = vault.dispatch('files', dict(hash=self.h))
        vault.dispatch('source',d)
        self.assertEqual(before,vault.dispatch('files',dict(hash=self.h)))
        self.assertIn('lastUsed',before['files'][0])
        self.assertNotIn('lastUsed',before['files'][1])
        d['files'][1]['id']=1
        self.assertRaises(vault.Issue,vault.dispatch,'source',d)

    def test_shadow_handles_webui_removal_and_excluded_episode(self):
        vault.add(dict(uri=fixture.uri,key=self.key))
        self.t.update(magnet_uri=fixture.uri,added_on=123)
        self.fs[0].update(name=self.pick['name'],priority=0)
        row, = vault.dispatch('list',{})['items']
        self.assertTrue(row['sourceSaved'] and row['sourceReplay'])
        self.assertNotIn('archived',row['extras'][0])
        vault.dispatch('source',self.pick)
        row, = vault.dispatch('list',{})['items']
        self.assertTrue(row['extras'][0]['online'] and row['extras'][0]['lastUsed'])
        self.assertTrue(vault.dispatch('online',dict(self.pick,id=0,session=7))['proof'])
        self.t={}
        vault.init_history()
        row, = vault.dispatch('list',{})['archives']
        self.assertFalse(row['torrserverArchive'])
        self.assertTrue(row['restorable'])
        self.assertEqual(row['total'],3)
        self.assertNotIn('tracker.test',json.dumps(row))

    def test_private_and_draft_never_promoted_by_capture(self):
        vault.add(dict(uri=fixture.uri,key=self.key,pick=True))
        self.t.update(magnet_uri=fixture.uri,added_on=123,state='stoppedDL')
        vault.dispatch('list',{})
        self.assertIsNone(archives.find(vault.DB,self.h))
        self.properties=dict(private=True)
        self.t.update(tags=vault.TAG+','+self.key,state='downloading')
        row=vault.dispatch('files',dict(hash=self.h))
        self.assertFalse(row['sourceReplay'] or any(f['online'] for f in row['files']))
        self.t={}
        self.assertRaises(vault.Issue,vault.dispatch,'source',self.pick)

    def test_partial_native_manifest_maps_by_unique_relative_path(self):
        vault.dispatch('source',self.pick)
        target=dict(id=0,name=self.pick['name'],size=6)
        self.fs[1].update(name='S01E01.mkv')
        start=vault.dispatch('add',dict(archive=self.h,key=self.key,pick=True,restore=target))
        self.t['infohash_v1']=self.h
        args=dict(start,ids=[2],restore=target)
        self.assertRaises(vault.Issue,vault.dispatch,'choose',dict(args,ids=[0]))
        with patch.dict(self.fs[2],name='S01E01.mkv'):
            self.assertRaises(vault.Issue,vault.dispatch,'choose',args)
        self.assertFalse(any(k=='filePrio' for k,_ in self.calls))
        vault.dispatch('choose',args)
        self.assertEqual([f['priority'] for f in self.fs],[0,1,0])
        self.assertGreater(vault.dispatch('files',dict(hash=self.h))['files'][1]['lastUsed'],0)

    def test_whole_native_release_waits_for_metadata_and_mirrors_all_files(self):
        vault.dispatch('source', self.pick)
        before = vault.dispatch('files', dict(hash=self.h))
        release = dict(archive=self.h, key=self.key, pick=True, sourceRev=before['sourceRev'])
        with patch.object(vault, 'files', return_value=[]):
            ticket = vault.dispatch('add', release)
        self.t.update(infohash_v1=self.h, state='metaDL')
        self.assertFalse(vault.dispatch('files', ticket)['files'])
        self.assertRaises(vault.Issue, vault.dispatch, 'choose', dict(ticket, allFiles=True))
        self.fs[1].update(name='S01E01.mkv', priority=0)
        self.t.update(state='stoppedDL')
        row = vault.dispatch('files', ticket)
        self.assertEqual((row['fileCount'], row['fullSize']), (3,18))
        self.assertFalse(any(k in ('start','removeTags','filePrio') for k,_ in self.calls))
        vault.dispatch('choose', dict(ticket, allFiles=True))
        self.assertEqual([f['priority'] for f in self.fs], [1,1,1])
        after = archives.find(vault.DB, self.h)
        self.assertFalse(after['torrserverArchive'])
        self.assertGreater(after['sourceRev'], before['sourceRev'])
        self.assertEqual(len(after['videos']), 3)
        self.assertEqual(after['videos'][1]['lastUsed'], before['files'][0]['lastUsed'])
        self.assertFalse(vault.history(self.h))

    def test_history_cannot_be_reassigned_by_a_different_index(self):
        vault.dispatch('source',self.pick)
        with closing(sqlite3.connect(vault.DB)) as db,db:
            db.execute("INSERT INTO progress VALUES(1,?,0,3,20,15)", (self.h,))
        self.fs[1].update(name='S01E01.mkv')
        self.assertRaises(vault.Issue,vault.add,dict(uri=fixture.uri,key=self.key))
        self.assertFalse(any(k in ('start','removeTags','filePrio') for k,_ in self.calls))
        # Also cover a task started directly from the WebUI.
        self.t.update(infohash_v1=self.h, tags=vault.TAG+','+self.key,state='downloading')
        self.assertRaises(vault.Issue,vault.dispatch,'files',dict(hash=self.h))
        self.assertTrue(archives.find(vault.DB,self.h)['torrserverArchive'])
        self.assertEqual(vault.history(self.h)['0']['time'],3)


if __name__ == '__main__':
    unittest.main()

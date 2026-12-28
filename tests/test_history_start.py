"""History guards use disposable SQLite volumes only."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

if Path(__file__).parent.name == 'tests':
    root = Path(__file__).resolve().parents[1]
    sys.path[:0] = [str(root/'server'), str(root/'container')]

import history
from start import preserve_history


class HistoryStartup(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)/'history-v2.sqlite3'
        self.snapshot = self.path.with_name(f'history-v2.before-schema-{history.HISTORY_SCHEMA}.sqlite3')

    def test_only_empty_optional_volume_can_start_fresh(self):
        preserve_history(self.path, required=False)
        self.assertFalse(self.path.exists())
        with self.assertRaises(sqlite3.Error):
            preserve_history(self.path, required=True)
        history.init_history(self.path, '')
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('ALTER TABLE progress RENAME COLUMN seconds TO wrong_column')
        with self.assertRaises(sqlite3.Error):
            preserve_history(self.path, required=False)
        self.assertFalse(self.snapshot.exists())

    def test_snapshot_covers_wal_and_profile_once(self):
        history.init_history(self.path, 'http://lampa.test')
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.execute("INSERT INTO home_sync VALUES(3,'book:1',123,NULL)")
            db.commit()
            preserve_history(self.path, required=False)
            db.execute("UPDATE home_sync SET changed=456")
            db.commit()
        preserve_history(self.path)
        with closing(sqlite3.connect(self.snapshot)) as saved:
            self.assertEqual(saved.execute('SELECT changed FROM home_sync').fetchall(), [(123,)])
        with closing(sqlite3.connect(self.path)) as live:
            self.assertEqual(live.execute('SELECT changed FROM home_sync').fetchall(), [(456,)])
        self.path.unlink()
        with self.assertRaises(sqlite3.Error):
            preserve_history(self.path, required=False)
        self.assertFalse(self.path.exists())

    def test_alpha_one_upgrade_does_not_rewrite_old_history(self):
        import archives
        history.init_history(self.path, 'http://lampa.test')
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('DROP TABLE watch_dates')
            db.execute("INSERT INTO progress VALUES(22,'sample',8,728,1440,51)")
            db.execute("INSERT INTO manual_changes VALUES('sample',8,12)")
            db.execute("INSERT INTO seasons VALUES('sample',2)")
            db.execute("INSERT INTO home_sync VALUES(4,'like:7',1400,NULL)")
            db.execute("INSERT INTO imports VALUES(2)")
        legacy = self.path.with_name('history-v2.before-schema-1.sqlite3')
        legacy.write_bytes(self.path.read_bytes())
        preserve_history(self.path)
        history.init_history(self.path, 'http://lampa.test')
        archives.init(self.path)
        preserve_history(self.path)
        with closing(sqlite3.connect(self.path)) as db:
            for backup in (legacy, self.snapshot):
                with closing(sqlite3.connect(backup)) as saved:
                    for table in ('progress', 'seasons', 'manual_changes', 'imports', 'home_sync'):
                        query = 'SELECT * FROM ' + table
                        self.assertEqual(db.execute(query).fetchall(), saved.execute(query).fetchall())
                    self.assertFalse(saved.execute("SELECT 1 FROM sqlite_master WHERE name='watch_dates'").fetchall())
        row = history.library_metadata(self.path, ['sample'])['sample']
        self.assertEqual(row['history']['8']['time'], 728)
        self.assertNotIn('lastWatched', row)

    def test_publication_failure_leaves_source_and_no_partial_snapshot(self):
        history.init_history(self.path, '')
        before = self.path.read_bytes()
        with patch('start.os.link', side_effect=OSError('no space')), self.assertRaises(OSError):
            preserve_history(self.path)
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])
        self.assertEqual(self.path.read_bytes(), before)

    def test_completed_timeline_survives_replay_and_initial_import_until_explicit_zero(self):
        history.init_history(self.path, 'local')
        def send(since,at,seconds,seed=False):
            value = dict(time=seconds,duration=100,percent=seconds,card='tv_1',season=1,episode=1)
            event = dict(key='time:101',at=at,value=value)
            return history.home_sync(self.path,dict(since=since,changes=[event],seed=seed))
        first = send(0,1,93)
        cursor = first['since']
        send(cursor,2,0,seed=True)
        for at,seconds in ((3,2),(4,95)):
            reply = send(cursor,at,seconds)
            self.assertEqual(reply['items'],first['items'])
            self.assertEqual(reply['since'],cursor)
        reset = send(cursor,5,0)
        self.assertEqual(reset['items'][0][1]['percent'],0)
        newer = send(reset['since'],6,42)
        self.assertEqual(newer['items'][0][1]['time'],42)

    def test_failed_upgrade_keeps_both_attempts_and_old_tombstones(self):
        history.init_history(self.path, 'local')
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('PRAGMA user_version=2')
            db.execute("INSERT INTO home_sync VALUES(4,'wath:7',15,NULL)")
        preserve_history(self.path)
        show = dict(title='Serial',source='tmdb',media_type='tv',id=7)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("INSERT INTO home_sync VALUES(5,'history:7',25,?)",(json.dumps(show),))
        preserve_history(self.path)
        history.init_history(self.path, 'local')
        counts = []
        for copy in self.path.parent.glob('*.before-schema-*.sqlite3'):
            with closing(sqlite3.connect(copy)) as db:
                counts.append(db.execute('SELECT COUNT(*) FROM home_sync').fetchone()[0])
        self.assertEqual(sorted(counts),[1,2])
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute('SELECT rev,item,changed FROM home_sync ORDER BY rev').fetchall(),
                             [(4,'wath:7',15),(5,'history:7:tv',25)])
        def sync(*changes, seed=False):
            return history.home_sync(self.path,dict(since=0,typed=True,seed=seed,changes=list(changes)))
        film = dict(title='Movie',source='tmdb')
        sync(dict(key='wath:7:movie',at=99,value=film),seed=True)
        self.assertEqual(sync()['since'],5)
        sync(dict(key='wath:7:movie',at=21,value=film),dict(key='wath:7:tv',at=26,value=show))
        sync(dict(key='wath:7:movie',at=31,value=None))
        sync(dict(key='wath:7',at=40,value=None))
        sync(dict(key='wath:7:movie',at=50,value=film),seed=True)
        rows = dict(sync()['items'])
        self.assertEqual(rows['wath:7:tv']['title'],'Serial')
        self.assertIsNone(rows['wath:7:movie'])


if __name__ == '__main__':
    unittest.main()

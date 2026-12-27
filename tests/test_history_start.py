"""History guards use disposable SQLite volumes only."""
from contextlib import closing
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
        self.snapshot = self.path.with_name('history-v2.before-schema-1.sqlite3')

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

    def test_publication_failure_leaves_source_and_no_partial_snapshot(self):
        history.init_history(self.path, '')
        before = self.path.read_bytes()
        with patch('start.os.link', side_effect=OSError('no space')), self.assertRaises(OSError):
            preserve_history(self.path)
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])
        self.assertEqual(self.path.read_bytes(), before)


if __name__ == '__main__':
    unittest.main()

"""Metadata retained after explicit deletion. No files, tracker URLs or credentials."""
import json
import sqlite3
import time
from contextlib import closing


def init(path):
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS saved_sources(
            torrent TEXT PRIMARY KEY, item TEXT NOT NULL, name TEXT NOT NULL,
            reusable INTEGER NOT NULL, manifest TEXT NOT NULL,
            added INTEGER NOT NULL, removed INTEGER NOT NULL)""")
        db.execute('CREATE INDEX IF NOT EXISTS source_item ON saved_sources(item)')


def remember(path, key, tasks, public):
    """Commit a whole card before qBittorrent starts deleting data.

    The manifest uses the same identities as progress and season overrides.
    Never duplicate position data here, since other devices can change it.
    """
    if not key.startswith(('ln-tv-', 'ln-movie-')):
        return
    records = []
    now = time.time_ns() // 1000000
    for task in tasks:
        videos = [dict(id=f['id'], name=f['name'], size=f['size'])
                  for f in task['manifest'] if f['video'] and f['size'] > 0]
        if videos:
            records.append((task['hash'], key, task['name'], task['hash'] in public,
                            json.dumps(videos, ensure_ascii=False, separators=(',', ':')),
                            task.get('added_on') or 0, now))
    if records:
        with closing(sqlite3.connect(path)) as db, db:
            db.executemany("""INSERT OR REPLACE INTO saved_sources
                (torrent,item,name,reusable,manifest,added,removed) VALUES (?,?,?,?,?,?,?)""",
                records)


def sources(path, *, scope=None, torrent=None):
    if scope == '' or not path.is_file():
        return {}
    query = 'SELECT torrent,item,name,reusable,added,removed'
    if scope is None:
        query += ',manifest'
    query += ' FROM saved_sources'
    params = ()
    if torrent is not None:
        query += ' WHERE torrent=?'
        params = (torrent,)
    elif scope is not None:
        query += ' WHERE item=?'
        params = (scope,)
    with closing(sqlite3.connect(path)) as db:
        rows = db.execute(query + ' ORDER BY removed DESC, rowid', params).fetchall()
    return {h: dict(hash=h, key=key, name=name, restorable=bool(reusable), addedOn=added,
                    archivedAt=removed, videos=json.loads(payload[0]) if payload else [])
            for h, key, name, reusable, added, removed, *payload in rows}


def find(path, h):
    return sources(path, torrent=h).get(h)


def same_file(source, name, size, index):
    return source and type(index) is int and index >= 0 and type(size) is int and size > 0 and any(
        (f['id'], f['name'], f['size']) == (index, name, size) for f in source['videos'])


def row(source, metadata, *, enabled, online, details=False):
    """Project a historical release separately from live storage accounting."""
    data = dict(source, archived=True, state='archived', size=0, left=0, progress=0,
                speed=0, failure=None, pick=False, ready=0, **metadata)
    videos = data.pop('videos')
    data['restorable'] = source['restorable'] and enabled
    streamable = data['restorable'] and online
    if details:
        data['files'] = [dict(f, video=True, priority=1, progress=0, url='',
                              archived=True, online=streamable) for f in videos]
    elif videos:
        data['tracks'] = [dict(f, ready=False, archived=True, online=streamable) for f in videos]
    if videos:
        data['total'] = len(videos)
    return data

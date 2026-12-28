"""Release identities and video manifests. Never store tracker URLs or credentials."""
import json
import sqlite3
import time
from contextlib import closing
import re
from errors import check


def init(path):
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS saved_sources(
            torrent TEXT PRIMARY KEY, item TEXT NOT NULL, name TEXT NOT NULL,
            reusable INTEGER NOT NULL, manifest TEXT NOT NULL,
            added INTEGER NOT NULL, removed INTEGER NOT NULL)""")
        if 'origin' not in {r[1] for r in db.execute('PRAGMA table_info(saved_sources)')}:
            db.execute("ALTER TABLE saved_sources ADD COLUMN origin TEXT NOT NULL DEFAULT 'vault'")
        db.execute('CREATE INDEX IF NOT EXISTS source_item ON saved_sources(item)')


def same_path(a, b):
    # Some clients include a single torrent root, others leave it out.
    return (a == b or a.partition('/')[2] == b or b.partition('/')[2] == a)


def match(files, file):
    matches = [f for f in files if f['size'] == file['size'] and same_path(f['name'], file['name'])]
    return matches[0] if len(matches) == 1 else None


def identity(f):
    return {k:f[k] for k in ('id', 'name', 'size')}


def enrich(videos, source):
    if not source:
        return
    by_id = {f['id']:f for f in source['videos']}
    for f in videos:
        previous = match(source['videos'],f) if source['torrserverArchive'] else by_id.get(f['id'])
        if previous and previous['size'] == f['size'] and same_path(previous['name'], f['name']):
            for field in ('lastUsed', 'season', 'episode'):
                if field in previous:
                    f[field] = previous[field]


def encode(videos):
    return json.dumps(videos, ensure_ascii=False, separators=(',', ':'))


def mirror(path, task, key, videos, previous, public):
    """Keep a shadow while downloading. No DELETE or change to progress."""
    enrich(videos, previous)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("""INSERT OR REPLACE INTO saved_sources
            (torrent,item,name,reusable,manifest,added,removed,origin)
            VALUES (?,?,?,?,?,?,?, 'qbt')""",
            (task['hash'], key, task['name'], public, encode(videos), task.get('added_on') or 0,
             previous['archivedAt'] if previous else 0))


def valid_name(value, limit):
    return (isinstance(value, str) and 0 < len(value) <= limit and value.strip()
            and not re.search(r'[\x00-\x1f\x7f?\\]|://|magnet:|(?:passkey|token|password|&tr)=|(?:^|/)\.{1,2}(?:/|$)', value, re.I)
            and not value.startswith('/'))


def native_files(data, video):
    """A trusted home profile can send a selected file or a bounded one-off import."""
    key = data.get('key')
    check(isinstance(key, str) and re.fullmatch('ln-(movie|tv)-[1-9][0-9]{0,13}', key))
    if 'files' in data:
        check(set(data) == {'key','hash','files','title','addedOn'} and valid_name(data['title'], 512))
        check(type(data['addedOn']) is int and 0 < data['addedOn'] <= int(time.time()) + 3600)
        files = data['files']
        check(isinstance(files, list) and len(files) <= 2000)
    else:
        files = [{k:v for k,v in data.items() if k not in ('key','hash')}]
    result = []
    ids = set()
    for f in files:
        check(isinstance(f, dict) and set(f) in ({'id','name','size'}, {'id','name','size','season','episode'}))
        check(type(f['id']) is int and 1 <= f['id'] <= 1000000 and f['id'] not in ids)
        check(type(f['size']) is int and 0 < f['size'] < 2**53 and valid_name(f['name'], 4096) and video(f))
        if 'season' in f:
            check(key.startswith('ln-tv-') and type(f['season']) is int and 0 <= f['season'] <= 9999
                  and type(f['episode']) is int and 1 <= f['episode'] <= 9999)
        ids.add(f['id'])
        result.append(dict(f, id=f['id']-1))
    return result


def native(path, data, incoming, previous):
    """A list import is never a viewing event. Preserve newer, per-file selections."""
    h, key = data['hash'], data['key']
    imported = 'files' in data
    now = time.time_ns() // 1000000
    check(not previous or previous['key'] == key, 'Раздача относится к другой карточке')
    videos = {f['id']:f for f in previous['videos']} if previous else {}
    for entry in incoming:
        if previous and not previous['torrserverArchive']:
            f = match(previous['videos'], entry)
            check(f, 'Файл не совпадает с сохранённой раздачей')
        else:
            f = videos.setdefault(entry['id'], entry)
            check(f['size'] == entry['size'] and same_path(f['name'], entry['name']),
                  'Файл не совпадает с сохранённой раздачей')
        if not imported:
            f['lastUsed'] = now
            if 'season' in entry:
                f.update(season=entry['season'], episode=entry['episode'])
    check(len(videos) <= 10000)
    manifest = encode([videos[i] for i in sorted(videos)])
    with closing(sqlite3.connect(path)) as db, db:
        if previous:
            db.execute('UPDATE saved_sources SET manifest=? WHERE torrent=? AND item=?', (manifest,h,key))
        else:
            title = data['title'] if imported else incoming[0]['name'].split('/')[0][:240]
            stamp = data.get('addedOn', now//1000)
            db.execute("""INSERT INTO saved_sources
                (torrent,item,name,reusable,manifest,added,removed,origin)
                VALUES (?,?,?,1,?,?,?,'torrserver')""", (h,key,title,manifest,stamp,stamp*1000))
    return dict(ok=True, files=len(videos))


def decorate(row, source):
    watches = row.pop('_watched', {})
    if source and source['key'] == row['key'] and not row.get('archived'):
        row['sourceSaved'] = True
        row['sourceReplay'] = source['restorable']
    for field in ('files','tracks','extras'):
        if field not in row:
            continue
        videos = [f.copy() for f in row[field]]
        if source and not row.get('archived') and source['key'] == row['key']:
            known = {f['id']:f for f in source['videos']}
            for f in videos:
                old = known.get(f['id'])
                if old and f['name'] == old['name']:
                    for k in ('lastUsed','season','episode'):
                        if k in old:
                            f[k] = old[k]
        for f in videos:
            if f['id'] in watches:
                f['lastUsed'] = max(watches[f['id']], f.get('lastUsed',0))
        row[field] = videos
    return row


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
            enrich(videos, find(path, task['hash']))
            records.append((task['hash'], key, task['name'], task['hash'] in public,
                            encode(videos),
                            task.get('added_on') or 0, now))
    if records:
        with closing(sqlite3.connect(path)) as db, db:
            db.executemany("""INSERT OR REPLACE INTO saved_sources
                (torrent,item,name,reusable,manifest,added,removed) VALUES (?,?,?,?,?,?,?)""",
                records)


def sources(path, *, scope=None, torrent=None):
    if scope == '' or not path.is_file():
        return {}
    query = 'SELECT torrent,item,name,reusable,added,removed,origin'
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
                    archivedAt=removed, torrserverArchive=origin=='torrserver',
                    videos=json.loads(payload[0]) if payload else [])
            for h, key, name, reusable, added, removed, origin, *payload in rows}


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
    return decorate(data, source)

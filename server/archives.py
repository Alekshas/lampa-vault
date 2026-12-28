"""Release identities and video manifests. Never store tracker URLs or credentials."""
import json
import sqlite3
import time
from contextlib import closing
import re
from errors import Issue, check


def init(path):
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS saved_sources(
            torrent TEXT PRIMARY KEY, item TEXT NOT NULL, name TEXT NOT NULL,
            reusable INTEGER NOT NULL, manifest TEXT NOT NULL,
            added INTEGER NOT NULL, removed INTEGER NOT NULL)""")
        columns = {r[1] for r in db.execute('PRAGMA table_info(saved_sources)')}
        if 'origin' not in columns:
            db.execute("ALTER TABLE saved_sources ADD COLUMN origin TEXT NOT NULL DEFAULT 'vault'")
        if 'version' not in columns:
            db.execute("ALTER TABLE saved_sources ADD COLUMN version INTEGER NOT NULL DEFAULT 1")
        if 'privacy' not in columns:
            # A previous denial may mean either private or not yet verified.
            db.execute("ALTER TABLE saved_sources ADD COLUMN privacy INTEGER")
            db.execute("UPDATE saved_sources SET privacy=0 WHERE reusable=1")
        if 'hidden' not in columns:
            # Keep the canonical manifest intact for identity and history checks.
            db.execute("ALTER TABLE saved_sources ADD COLUMN hidden TEXT NOT NULL DEFAULT '[]'")
        db.execute('CREATE INDEX IF NOT EXISTS source_item ON saved_sources(item)')


def same_path(a, b):
    # Some clients include a single torrent root, others leave it out.
    return (a == b or a.partition('/')[2] == b or b.partition('/')[2] == a)


def match(files, file):
    matches = [f for f in files if f['size'] == file['size'] and same_path(f['name'], file['name'])]
    return matches[0] if len(matches) == 1 else None


def identity(f):
    return {k:f[k] for k in ('id', 'name', 'size')}


def hidden_ids(source):
    if not source:
        return set()
    if source['hidden'] == '*':
        return {f['id'] for f in source['videos']}
    return set(source['hidden'])


def linked(source):
    hidden = hidden_ids(source)
    return [f for f in source['videos'] if f['id'] not in hidden]


def unlink(path, source, data):
    """An explicit change to a saved link, never a qBittorrent operation."""
    check(set(data) == {'hash','key','sourceRev','ids','confirm'} and data['confirm'] is True)
    check(source and source['hidden'] != '*' and source['key'] == data['key']
          and type(data['sourceRev']) is int and data['sourceRev'] == source['sourceRev'],
          'Связь с раздачей изменилась. Откройте список заново.')
    ids = data['ids']
    value = '*'
    if ids is not None:
        check(source['key'].startswith('ln-tv-') and isinstance(ids, list) and ids
              and all(type(i) is int for i in ids) and len(ids) == len(set(ids)))
        # A partial action may never silently detach the entire card.
        check(set(ids) < {f['id'] for f in linked(source)}, 'Состав сезонов изменился. Откройте список заново.')
        value = encode(sorted(hidden_ids(source).union(ids)))
    with closing(sqlite3.connect(path)) as db, db:
        changed = db.execute("""UPDATE saved_sources SET hidden=?,version=version+1
            WHERE torrent=? AND item=? AND version=?""",
            (value, data['hash'], data['key'], data['sourceRev']))
        check(changed.rowcount == 1, 'Раздача изменилась. Откройте список заново.')
    return dict(ok=True)


def enrich(videos, source, selected):
    if not source:
        return []
    hidden, keep = hidden_ids(source), []
    by_id = {f['id']:f for f in source['videos']}
    for f in videos:
        previous = match(source['videos'],f) if source['torrserverArchive'] else by_id.get(f['id'])
        if previous and previous['size'] == f['size'] and same_path(previous['name'], f['name']):
            if previous['id'] in hidden and f['id'] not in selected:
                keep.append(f['id'])
            for field in ('lastUsed', 'season', 'episode'):
                if field in previous:
                    f[field] = previous[field]
    return keep


def encode(videos):
    return json.dumps(videos, ensure_ascii=False, separators=(',', ':'))


def mirror(path, task, key, videos, previous, public, selected):
    """Keep a shadow while downloading. No DELETE or change to progress."""
    hidden = enrich(videos, previous, selected)
    with closing(sqlite3.connect(path)) as db, db:
        store_source(db, task, key, videos, public, previous['archivedAt'] if previous else 0, 'qbt', hidden)


def display_name(name):
    # A title is cosmetic. Never rewrite a media path to make it look safe.
    return name if valid_name(name, 512) else 'Раздача'


def store_source(db, task, key, videos, public, removed, origin, hidden):
    check(all(valid_name(f['name'], 4096) for f in videos),
          'Не удалось безопасно сохранить имена файлов. Проверьте раздачу.')
    result = db.execute("""INSERT INTO saved_sources
        (torrent,item,name,reusable,manifest,added,removed,origin,privacy,hidden)
        VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(torrent) DO UPDATE SET
        name=excluded.name, reusable=excluded.reusable, manifest=excluded.manifest,
        added=excluded.added, removed=excluded.removed, origin=excluded.origin,
        privacy=excluded.privacy, hidden=excluded.hidden, version=version+1 WHERE item=excluded.item""",
        (task['hash'], key, display_name(task['name']), public is True, encode(videos),
         task.get('added_on') or 0, removed, origin, None if public is None else not public,
         '*' if hidden and len(hidden) == len(videos) else encode(hidden)))
    check(result.rowcount == 1, 'Раздача относится к другой карточке')


def valid_name(value, limit):
    return (isinstance(value, str) and 0 < len(value) <= limit and value.strip()
            and not re.search(r'[\x00-\x1f\x7f\\]|://|magnet:|[?&][^\s/]*=|(?:passkey|token|password|&tr)=|(?:^|/)\.{1,2}(?:/|$)', value, re.I)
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
    hidden = hidden_ids(previous)
    for entry in incoming:
        if previous and not previous['torrserverArchive']:
            f = match(previous['videos'], entry)
            check(f, 'Файл не совпадает с сохранённой раздачей')
        else:
            f = videos.setdefault(entry['id'], entry)
            check(f['size'] == entry['size'] and same_path(f['name'], entry['name']),
                  'Файл не совпадает с сохранённой раздачей')
        if not imported:
            hidden.discard(f['id'])
            f['lastUsed'] = now
            if 'season' in entry:
                f.update(season=entry['season'], episode=entry['episode'])
    check(len(videos) <= 10000)
    manifest = encode([videos[i] for i in sorted(videos)])
    with closing(sqlite3.connect(path)) as db, db:
        if previous:
            mask = '*' if imported and previous['hidden']=='*' else encode(sorted(hidden))
            db.execute("""UPDATE saved_sources SET manifest=?,hidden=?,version=version+1
                       WHERE torrent=? AND item=? AND (manifest<>? OR hidden<>?)""",
                       (manifest,mask,h,key,manifest,mask))
        else:
            title = data['title'] if imported else incoming[0]['name'].split('/')[0][:240]
            stamp = data.get('addedOn', now//1000)
            db.execute("""INSERT INTO saved_sources
                (torrent,item,name,reusable,manifest,added,removed,origin,privacy)
                VALUES (?,?,?,1,?,?,?,'torrserver',0)""", (h,key,title,manifest,stamp,stamp*1000))
    return dict(ok=True, files=len(videos))


def decorate(row, source):
    watches = row.pop('_watched', {})
    if source and source['key'] == row['key'] and not row.get('archived'):
        row['sourceRev'] = source['sourceRev']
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
            previous = find(path, task['hash'])
            check(not previous or previous['key'] == key, 'Раздача относится к другой карточке')
            hidden = enrich(videos, previous, {f['id'] for f in task['manifest'] if f['priority']})
            records.append((task, videos, hidden))
    if records:
        with closing(sqlite3.connect(path)) as db, db:
            for task, videos, hidden in records:
                store_source(db, task, key, videos, public.get(task['hash']), now, 'vault', hidden)


def mark_removed(path, missing):
    """Only call after a successful, complete qBittorrent inventory."""
    if not missing:
        return
    stamp = time.time_ns() // 1000000
    with closing(sqlite3.connect(path)) as db, db:
        db.executemany("""UPDATE saved_sources SET removed=?,version=version+1
            WHERE torrent=? AND removed=0 AND origin='qbt'""", ((stamp, h) for h in missing))


def decode_manifest(raw):
    rows = json.loads(raw)
    if not isinstance(rows, list):
        raise ValueError()
    seen = set()
    for f in rows:
        if (not isinstance(f, dict) or type(f.get('id')) is not int or f['id'] < 0 or f['id'] in seen
                or type(f.get('size')) is not int or f['size'] <= 0 or not valid_name(f.get('name'), 4096)
                or f.keys() - {'id','name','size','lastUsed','season','episode'}
                or ('season' in f) != ('episode' in f)
                or any(k in f and (type(f[k]) is not int or f[k] < 0) for k in ('lastUsed','season','episode'))):
            raise ValueError()
        seen.add(f['id'])
    return rows


def sources(path, *, scope=None, torrent=None):
    if scope == '' or not path.is_file():
        return {}
    query = 'SELECT torrent,item,name,reusable,added,removed,origin,version,privacy,hidden'
    if scope is None or torrent is not None:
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
    out = {}
    for h, key, name, reusable, added, removed, origin, version, privacy, hidden, *payload in rows:
        try:
            videos = decode_manifest(payload[0]) if payload else []
            if hidden != '*':
                hidden = json.loads(hidden)
                if (not isinstance(hidden, list) or not all(type(i) is int for i in hidden)
                        or (payload and hidden and not set(hidden) < {f['id'] for f in videos})):
                    raise ValueError()
            if (not isinstance(key,str) or not re.fullmatch(r'ln-(movie|tv)-[0-9]{1,14}',key)
                    or not isinstance(h,str) or not re.fullmatch('[a-f0-9]{40}',h)
                    or any(type(n) is not int or n < 0 for n in (added, removed, version))
                    or origin not in ('vault','qbt','torrserver') or privacy not in (None,0,1)
                    or reusable not in (0,1)):
                raise ValueError()
        except (ValueError,TypeError,RecursionError):
            if torrent is not None:
                raise Issue('Повреждена запись раздачи. Проверьте архив Vault.') from None
            out[h] = dict(damaged=True)
            continue
        out[h] = dict(hash=h, key=key, name=display_name(name), restorable=reusable==1 and privacy==0,
                      addedOn=added, archivedAt=removed, torrserverArchive=origin=='torrserver',
                      sourceRev=version, unverified=privacy is None, videos=videos, hidden=hidden)
    return out


def find(path, h):
    return sources(path, torrent=h).get(h)


def same_file(source, name, size, index):
    return source and type(index) is int and index >= 0 and type(size) is int and size > 0 and any(
        (f['id'], f['name'], f['size']) == (index, name, size) for f in linked(source))


def row(source, metadata, *, enabled, online, details=False):
    """Project a historical release separately from live storage accounting."""
    data = dict(source, archived=True, state='archived', size=0, left=0, progress=0,
                speed=0, failure=None, pick=False, ready=0, **metadata)
    videos = linked(source)
    del data['hidden'], data['videos']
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

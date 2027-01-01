"""SQLite persistence for per-file progress, season overrides and the local Lampa profile."""
import json, re, sqlite3, time
from contextlib import closing
from errors import Conflict, check


# Raise this for changes that older releases cannot safely open.
HISTORY_SCHEMA = 3


def migration_pending(db):
    version = db.execute('PRAGMA user_version').fetchone()[0]
    if version > HISTORY_SCHEMA:
        raise RuntimeError('History requires a newer Lampa Vault')
    columns = {row[1] for row in db.execute('PRAGMA table_info(saved_sources)')}
    # Older releases ignore these independent tables. Still take a fresh
    # pre-migration snapshot before creating either of them on schema 3.
    tables = db.execute("SELECT COUNT(*) FROM sqlite_master WHERE type='table' "
                        "AND name IN ('preferred_sources','season_marks')").fetchone()[0]
    return version < HISTORY_SCHEMA or tables < 2 or bool(columns and not {'origin','privacy','version'} <= columns)


def validate_history(db):
    """Reject a damaged or unrelated volume before any CREATE TABLE runs."""
    if db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
        raise RuntimeError('Invalid Lampa Vault history')
    db.execute('SELECT rev,torrent,file,seconds,duration,percent FROM progress LIMIT 0')
    db.execute('SELECT torrent,number FROM seasons LIMIT 0')
    db.execute('SELECT torrent,file,rev FROM manual_changes LIMIT 0')
    db.execute('SELECT id FROM imports LIMIT 0')
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='home_sync'").fetchone():
        db.execute('SELECT rev,item,changed,payload FROM home_sync LIMIT 0')
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='season_marks'").fetchone():
        db.execute('SELECT rev,item,season,episodes FROM season_marks LIMIT 0')


def init_history(path, sync_origin):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        migration_pending(db)
        db.execute("""CREATE TABLE IF NOT EXISTS progress(
            rev INTEGER PRIMARY KEY AUTOINCREMENT, torrent TEXT NOT NULL, file INTEGER NOT NULL,
            seconds INTEGER NOT NULL, duration INTEGER NOT NULL, percent INTEGER NOT NULL,
            UNIQUE(torrent,file))""")

        # A manual edit invalidates all older sessions, even after later playback.
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='manual_changes'").fetchone():
            db.execute("""CREATE TABLE manual_changes(
                torrent TEXT NOT NULL, file INTEGER NOT NULL, rev INTEGER NOT NULL,
                PRIMARY KEY(torrent,file))""")
            # Old rows don't distinguish a reset from playback. Start each
            # file at its existing revision without changing playback order.
            db.execute('INSERT INTO manual_changes SELECT torrent,file,rev FROM progress')
        db.execute('CREATE TABLE IF NOT EXISTS imports(id INTEGER PRIMARY KEY)')
        db.execute("""CREATE TABLE IF NOT EXISTS seasons(
            torrent TEXT PRIMARY KEY, number INTEGER NOT NULL)""")
        db.execute("""CREATE TABLE IF NOT EXISTS preferred_sources(
            item TEXT NOT NULL, season INTEGER NOT NULL, torrent TEXT NOT NULL, quality TEXT NOT NULL,
            PRIMARY KEY(item,season))""")
        db.execute('CREATE INDEX IF NOT EXISTS preferred_by_torrent ON preferred_sources(torrent)')
        # Manual season checks are independent of playback and profile status.
        db.execute("""CREATE TABLE IF NOT EXISTS season_marks(
            rev INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL, season INTEGER NOT NULL,
            episodes TEXT NOT NULL, UNIQUE(item,season))""")
        # Legacy positions have no date. Never invent one or touch the old rows.
        db.execute("""CREATE TABLE IF NOT EXISTS watch_dates(
            torrent TEXT NOT NULL, file INTEGER NOT NULL, watched INTEGER NOT NULL,
            PRIMARY KEY(torrent,file))""")
        # Only the last accepted write can extend an unacknowledged chain.
        db.execute("""CREATE TABLE IF NOT EXISTS playback_receipts(
            torrent TEXT NOT NULL, file INTEGER NOT NULL, rev INTEGER NOT NULL,
            session INTEGER NOT NULL, started INTEGER NOT NULL, seq INTEGER NOT NULL, base INTEGER NOT NULL,
            PRIMARY KEY(torrent,file))""")
        db.execute("""CREATE TABLE IF NOT EXISTS stream_grants(
            fingerprint BLOB PRIMARY KEY, expires INTEGER NOT NULL)""")
        if sync_origin:
            db.execute("""CREATE TABLE IF NOT EXISTS home_sync(
                rev INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL UNIQUE,
                changed INTEGER NOT NULL, payload TEXT)""")
            # Preserve the cursor, timestamp and payload, including imported
            # history. An old tombstone carries no type and stays untyped.
            legacy = db.execute("SELECT item,payload FROM home_sync WHERE payload IS NOT NULL "
                                "AND item NOT LIKE 'time:%' AND item NOT LIKE '%:%:%'").fetchall()
            for item, payload in legacy:
                try:
                    media = home_media(json.loads(payload))
                except (TypeError, ValueError):
                    continue
                if media:
                    db.execute('UPDATE OR IGNORE home_sync SET item=? WHERE item=?', (item+':'+media,item))
        db.execute('PRAGMA user_version = %d' % HISTORY_SCHEMA)


def season_marks(path, scope):
    query = 'SELECT item,season,rev,episodes FROM season_marks'
    with closing(sqlite3.connect(path)) as db:
        rows = db.execute(query) if scope is None else db.execute(query+' WHERE item=?', (scope,))
        return [dict(key=k, season=n, rev=r, episodes=json.loads(values)) for k,n,r,values in rows]


def change_season_marks(path, request):
    check(set(request) == {'key','season','rev','action','episodes','instance'})
    key, season, rev = request['key'], request['season'], request['rev']
    action, episodes = request['action'], request['episodes']
    check(isinstance(key, str) and re.fullmatch(r'ln-tv-[1-9][0-9]{0,13}', key))
    check(type(season) is int and 1 <= season <= 999 and type(rev) is int and 0 <= rev < 2**53)
    check(isinstance(episodes, list) and len(episodes) <= 1000)
    check((action == 'mark' and episodes) or (action == 'clear' and not episodes))
    check(all(type(n) is int and 1 <= n <= 1000 for n in episodes))
    with closing(sqlite3.connect(path)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT rev,episodes FROM season_marks WHERE item=? AND season=?',
                         (key,season)).fetchone()
        if rev != (row[0] if row else 0):
            raise Conflict('Отметки сезона уже изменились. Откройте меню ещё раз.')
        # A partial catalogue response must never clear a previous selection.
        old = json.loads(row[1]) if row else []
        values = sorted(set(old).union(episodes)) if action == 'mark' else []
        if values != old:
            # Retain an empty row after clearing to reject late writes.
            rev = db.execute('INSERT OR REPLACE INTO season_marks(item,season,episodes) VALUES(?,?,?)',
                             (key,season,json.dumps(values))).lastrowid
    return dict(key=key, season=season, rev=rev, episodes=values)


def remember_stream(path, fingerprint):
    # Persist only a digest. A grant is bound to the exact file and playback
    # session and has no authority to open streams or change the download.
    now = int(time.time())
    with closing(sqlite3.connect(path)) as db, db:
        db.execute('DELETE FROM stream_grants WHERE expires<=?', (now,))
        db.execute('INSERT OR REPLACE INTO stream_grants VALUES(?,?)', (fingerprint, now+7*86400))


def valid_stream(path, fingerprint):
    with closing(sqlite3.connect(path)) as db:
        return db.execute('SELECT 1 FROM stream_grants WHERE fingerprint=? AND expires>?',
                          (fingerprint, int(time.time()))).fetchone() is not None

# One local Lampa profile. This table never addresses qBittorrent files or
# modifies their playback history. A NULL payload remembers a removed bookmark.
HOME_KEY = re.compile(r'(time|history|like|book|wath|mark):([1-9][0-9]{0,13})(?::(tv|movie))?')
HOME_MARKS = ('look','viewed','scheduled','continued','thrown')
HOME_BATCH = 100


def home_media(value):
    if not isinstance(value,dict):
        return None
    if value.get('media_type')=='tv' or value.get('name') or value.get('original_name') or value.get('first_air_date'):
        return 'tv'
    if value.get('title'):
        return 'movie'


def home_payload(kind, item_id, value, changed, history_tail=False):
    if value is None:
        check(kind!='time')
        return None
    check(isinstance(value,dict))
    if kind=='time':
        s, length, pct = (value.get(k) for k in ('time','duration','percent'))
        check(all(type(n) is int and 0<=n<=604800 for n in (s,length)))
        check(type(pct) in (int,float) and 0<=pct<=100 and (not length or s<=length))
        clean = dict(time=s,duration=length,percent=pct,updated=changed)
        card = value.get('card')
        if isinstance(card,str) and re.fullmatch('[a-z0-9_]{1,64}',card):
            clean['card'] = card
            for key in ('season','episode'):
                n = value.get(key)
                if type(n) is int and 0<=n<=9999:
                    clean[key] = n
    else:
        check(value.get('source') in ('cub','tmdb'))
        clean = dict(id=int(item_id),source=value['source'])
        if history_tail:
            clean['historyTail'] = True
        if kind=='mark':
            check(value.get('mark') in HOME_MARKS)
            clean['mark'] = value['mark']
        for field in ('title','original_title','name','original_name','original_language','overview'):
            text = value.get(field)
            if isinstance(text,str) and text:
                clean[field] = re.sub(r'[<>\x00-\x1f]', ' ', text[:1200 if field=='overview' else 240])
        check(clean.get('title') or clean.get('name'))
        if value.get('media_type')=='tv' and not clean.get('name'):
            clean['name'] = clean['title']
        for field,pattern in (('poster_path',r'/[\w-]{1,128}\.(?:jpg|jpeg|png|webp)'),
                              ('backdrop_path',r'/[\w-]{1,128}\.(?:jpg|jpeg|png|webp)'),
                              ('release_date',r'[0-9-]{4,10}'), ('first_air_date',r'[0-9-]{4,10}')):
            text = value.get(field)
            if isinstance(text,str) and re.fullmatch(pattern,text):
                clean[field] = text
        rating = value.get('vote_average')
        if type(rating) in (float,int) and 0<=rating<=10:
            clean['vote_average'] = rating
        genres = value.get('genre_ids')
        if isinstance(genres,list):
            clean['genre_ids'] = [n for n in genres[:32] if type(n) is int and 0<n<1000000]
    return json.dumps(clean,ensure_ascii=False,separators=(',',':'))


def home_point(path, key):
    with closing(sqlite3.connect(path)) as db:
        row = db.execute('SELECT rev,payload FROM home_sync WHERE item=?', (key,)).fetchone()
    return (row[0], json.loads(row[1])) if row else (0, {})


def home_sync(path, d, *, expected_point=None):
    since, changes, seed = d.get('since'), d.get('changes'), d.get('seed',False)
    check(type(since) is int and 0<=since<2**53 and type(seed) is bool)
    check(isinstance(changes,list) and len(changes)<=HOME_BATCH)
    now = time.time_ns()//1000000
    typed = d.get('typed') is True
    batch = []
    for event in changes:
        check(isinstance(event,dict) and isinstance(event.get('key'),str) and 'value' in event)
        key, stamp = event['key'], event.get('at')
        match = HOME_KEY.fullmatch(key)
        check(match and type(stamp) is int and 0<=stamp<2**53)
        if match[3]:
            check(match[1]!='time')
            typed = True
        check(not seed or event['value'] is not None)
        # A first import has no bookmark timestamps. Never infer a removal
        # from a missing item or resurrect a previously deleted bookmark.
        if seed and match[1]!='time':
            stamp = 0
        stamp = min(stamp,now)
        removed = event.get('restoreRemovedAt')
        if removed is not None:
            # Recover undated history at the end of the list. Never interpret a
            # backup as a new watch or restore a later, deliberate removal.
            check(not seed and match[1]=='history' and stamp==0 and event['value'] is not None and
                  type(removed) is int and 0<removed<=now)
        payload = home_payload(match[1], match[2], event['value'], stamp, removed is not None)
        if payload and match[1]!='time':
            media = home_media(json.loads(payload))
            check(media and (not match[3] or match[3]==media))
            if not match[3]:
                key += ':' + media
        batch.append((key,stamp,payload,removed))
    with closing(sqlite3.connect(path)) as db, db:
        db.execute('BEGIN IMMEDIATE' if batch else 'BEGIN')
        # A player returning in another browser tab must not override a newer
        # edit, even one uploaded late with a timestamp before playback began.
        if expected_point is not None:
            item, rev = expected_point
            row = db.execute('SELECT rev,changed FROM home_sync WHERE item=?', (item,)).fetchone()
            if (row[0] if row else 0) != rev or (row and row[1] >= batch[0][1]):
                raise Conflict('Позиция уже изменена.')
        top = db.execute('SELECT COALESCE(MAX(rev),0) FROM home_sync').fetchone()[0]
        if since>top:
            return dict(reset=True)
        corrections = []
        for key, stamp, payload, removed in batch:
            if not payload and key.count(':')==1:
                # An older device can only delete an unambiguous title.
                known = db.execute('SELECT item,payload FROM home_sync WHERE item IN (?,?)',
                                   (key+':tv',key+':movie')).fetchall()
                if len(known)>1:
                    # Including tombstones: a delayed legacy removal must not
                    # target the surviving sibling or block the whole batch.
                    corrections.extend([k,json.loads(v) if v else None] for k,v in known)
                    continue
                if known:
                    key = known[0][0]
            old = db.execute('SELECT rev,changed,payload FROM home_sync WHERE item=?',(key,)).fetchone()
            if not old and key.count(':')==2:
                old = db.execute('SELECT rev,changed,payload FROM home_sync WHERE item=? AND payload IS NULL',
                                 (key.rsplit(':',1)[0],)).fetchone()
            if removed is not None:
                check(old and old[2] is None and old[1]==removed)
            elif old and stamp<=old[1]:
                # The client may have skipped this revision while a local edit was queued.
                if not seed and old[0]<=since and payload!=old[2]:
                    corrections.append([key,json.loads(old[2]) if old[2] else None])
                continue
            elif old and key.startswith('time:') and old[2]:
                # The native Timeline carries no session identity. Preserve a
                # finished point until an explicit zero, never on a seed import.
                prior = json.loads(old[2])
                point = json.loads(payload)
                if prior.get('percent',0) >= 90 and (seed or point['time'] or point['percent']):
                    if not seed and old[0] <= since:
                        corrections.append([key,prior])
                    continue
            db.execute('INSERT OR REPLACE INTO home_sync(item,changed,payload) VALUES(?,?,?)',
                       (key,stamp,payload))
        if seed or expected_point is not None:
            return dict(now=now)
        # Existing devices already have a sync cursor, but no bookmark dates.
        dates = {}
        if d.get('dates') is True:
            dates = dict(db.execute("SELECT item,changed FROM home_sync WHERE item NOT LIKE 'time:%' "
                                    "AND payload IS NOT NULL AND changed>0"))
        rows = db.execute('SELECT rev,item,payload,changed FROM home_sync WHERE rev>? ORDER BY rev LIMIT ?',
                          (since,HOME_BATCH+1)).fetchall()
    more = len(rows)>HOME_BATCH
    rows = rows[:HOME_BATCH]
    items = [[key,json.loads(data) if data else None] for _,key,data,_ in rows]
    result = dict(now=now,since=rows[-1][0] if rows else since,more=more,items=corrections+items)
    if 'dates' in d:
        dates.update((key,stamp) for _,key,_,stamp in rows if not key.startswith('time:'))
        result['dates'] = dates
    if not typed:
        # Older Lampa versions only understand list:id. Do not put typed
        # identifiers into their native numeric arrays.
        def legacy(key):
            return key.rsplit(':',1)[0] if key.count(':')==2 else key
        result['items'] = [[legacy(key), data] for key,data in result['items']]
        if 'dates' in result:
            result['dates'] = {legacy(key): stamp for key,stamp in dates.items()}
    return result


def prefer_source(path, item, season, h, quality):
    with closing(sqlite3.connect(path)) as db, db:
        db.execute('INSERT OR REPLACE INTO preferred_sources(item,season,torrent,quality) VALUES(?,?,?,?)',
                   (item, season, h, quality))


def season_number(path, h):
    if path.is_file():
        with closing(sqlite3.connect(path)) as db:
            row = db.execute('SELECT number FROM seasons WHERE torrent=?',(h,)).fetchone()
            if row:
                return row[0]


def history(path, h):
    if not path.is_file():
        return {}
    with closing(sqlite3.connect(path)) as db:
        return {str(i):dict(rev=r,time=s,duration=d,percent=p) for i,r,s,d,p in db.execute(
            'SELECT file,rev,seconds,duration,percent FROM progress WHERE torrent=?',(h,))}


def library_metadata(path, hashes, summary=False):
    """Read seasons and positions together. Release SQLite before querying qBittorrent."""
    data = {h: dict(historyRev=0) if summary else dict(historyRev=0, history={}, season=None) for h in hashes}
    if not data or not path.is_file():
        return data
    keys = list(data)
    with closing(sqlite3.connect(path)) as db:
        db.execute('BEGIN')
        for offset in range(0, len(keys), 400):
            batch = keys[offset:offset+400]
            where = ' WHERE torrent IN (' + ','.join('?' for _ in batch) + ')'
            for h, item, season, quality in db.execute(
                    'SELECT torrent,item,season,quality FROM preferred_sources' + where + ' ORDER BY season', batch):
                data[h].setdefault('_preferences', {}).setdefault(item, []).append(dict(season=season, quality=quality))
            if summary:
                for h, rev in db.execute('SELECT torrent,MAX(rev) FROM progress' + where + ' GROUP BY torrent', batch):
                    data[h]['historyRev'] = rev
                continue
            # A manual "done" also updates watch_dates. Only a playback revision
            # can resume a waiting series. Keep the existing history shape.
            for h, i, stamp, played in db.execute("""
                    SELECT torrent,file,watched,p.rev>COALESCE(m.rev,0)
                    FROM watch_dates JOIN progress p USING(torrent,file)
                    LEFT JOIN manual_changes m USING(torrent,file)""" + where, batch):
                data[h]['lastWatched'] = max(data[h].get('lastWatched',0), stamp)
                data[h].setdefault('_watched', {})[i] = stamp
                plays = data[h].setdefault('playedAt', {})
                if played:
                    plays[str(i)] = stamp
            for h, n in db.execute('SELECT torrent,number FROM seasons' + where, batch):
                data[h]['season'] = n
            for h, i, r, s, d, p in db.execute(
                    'SELECT torrent,file,rev,seconds,duration,percent FROM progress' + where, batch):
                data[h]['historyRev'] = max(data[h]['historyRev'], r)
                data[h]['history'][str(i)] = dict(rev=r, time=s, duration=d, percent=p)
    return data


def manual_revision(db, h, i):
    row = db.execute('SELECT rev FROM manual_changes WHERE torrent=? AND file=?',(h,i)).fetchone()
    return row[0] if row else 0


def save(path, h, i, rev, d, report, zidoo, tag):
    s, length, pct = d.get('time'), d.get('duration'), d.get('percent')
    check(all(type(x) is int and 0<=x<=604800 for x in (s,length,pct)))
    check(pct<=100 and (not length or s<=length))
    if d.get('action')=='reset':
        check(s==length==pct==0)
    else:
        check(d.get('action') in ('save','import','done') and (s or pct))
        if d['action']=='done':
            check(pct==100)
        if d['action']=='import':
            check(rev==0)
        if length and s:
            pct = max(1,round(100*s/length)) if pct!=100 else 100
    seq = report and report.get('seq')
    if seq is not None:
        check(type(seq) is int and 0<seq<2**53 and type(report.get('started')) is int
              and 0<report['started']<2**53)
    # Android reports the final time on return. Another player's newer
    # checkpoint must not discard this exit, even if the viewer rewound.
    with closing(sqlite3.connect(path)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        old = db.execute('SELECT rev,seconds,duration,percent FROM progress WHERE torrent=? AND file=?',
                         (h,i)).fetchone()
        current = old[0] if old else 0
        chain = None
        if seq is not None:
            chain = db.execute('SELECT seq,base FROM playback_receipts WHERE torrent=? AND file=? '
                               'AND rev=? AND session=? AND started=?',
                               (h,i,current,report['session'],report['started'])).fetchone()
            if chain and seq <= chain[0]:
                if seq == chain[0] and old[1:] == (s,length,pct):
                    return dict(rev=current,time=s,duration=length,percent=pct)
                raise Conflict('Позиция уже изменена.')
        # A newer seek may be in the local queue before the previous ACK.
        # Extend that exact chain only while its head is still authoritative.
        live = report is not None and not report.get('retry')
        follows = chain and rev >= chain[1]
        if current!=rev and not ((live or follows) and manual_revision(db,h,i)<=rev<current):
            raise Conflict('Прогресс изменился на другом устройстве. Откройте список заново.')
        if old and old[3] >= 90 and d['action']!='reset':
            # Only the player that crossed the finish threshold may advance
            # through the credits. A replay must not reorder the library.
            owner = follows or (zidoo and d.get('zidooRev') == current)
            if not owner or length != old[2] or s <= old[1] or pct < old[3]:
                return dict(rev=current,time=old[1],duration=old[2],percent=old[3])
        new = db.execute('INSERT OR REPLACE INTO progress(torrent,file,seconds,duration,percent) VALUES(?,?,?,?,?)',
                         (h,i,s,length,pct)).lastrowid
        if seq is not None:
            db.execute('INSERT OR REPLACE INTO playback_receipts VALUES(?,?,?,?,?,?,?)',
                       (h,i,new,report['session'],report['started'],seq,chain[1] if chain else current))
        if d['action']=='reset':
            db.execute('DELETE FROM watch_dates WHERE torrent=? AND file=?',(h,i))
        elif d['action']!='import':
            db.execute('INSERT OR REPLACE INTO watch_dates VALUES(?,?,?)',(h,i,time.time_ns()//1000000))
        if not zidoo and report is None:
            db.execute('INSERT OR REPLACE INTO manual_changes VALUES(?,?,?)',(h,i,new))
    print('NAS progress',d['action'],'file',i,'time',s,'duration',length,'percent',pct,tag,flush=True)
    return dict(rev=new,time=s,duration=length,percent=pct)


def assign(path, h, n):
    with closing(sqlite3.connect(path)) as db, db:
        if n == -1:
            db.execute('DELETE FROM seasons WHERE torrent=?',(h,))
        else:
            db.execute('INSERT OR REPLACE INTO seasons VALUES (?,?)',(h,n))


def checkpoint(path, h, i, sample, previous_rev, paused_rev, final):
    """Return the revision to write or the reason this sample must be skipped."""
    with closing(sqlite3.connect(path)) as db:
        row = db.execute('SELECT rev,seconds,duration FROM progress WHERE torrent=? AND file=?',
                         (h,i)).fetchone()
        rev = row[0] if row else 0
        if final and paused_rev is not None and rev != paused_rev:
            # Another player returned while the Zidoo picture was frozen.
            return rev, 'conflict'
        if rev != previous_rev:
            if manual_revision(db,h,i) > previous_rev:
                return rev, 'conflict'
            if not final:
                return rev, 'tracking'
        if row and row[1:] == sample and (not final or
                db.execute('SELECT MAX(rev) FROM progress').fetchone()[0] == rev):
            return rev, 'tracking'
    return rev, None

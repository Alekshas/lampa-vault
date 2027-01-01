"""Library, admission checks and download mutations. The media tree is read-only."""
import http.client
import ipaddress
import sqlite3
from contextlib import closing
from functools import partial
import base64, hashlib, hmac, json, os, re, secrets, shutil
import threading, time, urllib.error
from urllib.parse import quote
from pathlib import Path

import archives
import history as store
from errors import Issue, Unavailable, check
from qbittorrent import Client, HASH, magnet, torrent_id
from settings import (DB, WEB_HOST, ORIGINS, LAMPA_ORIGIN, SYNC_ORIGIN, PREVIEW,
                      TORRSERVER_MODE, TORRSERVER_URL)
from zidoo import Tracker, open_smb, seek_smb, zidoo_request

ROOT = Path('/data/torrents/lampa')
CAT = 'lampa'
TAG = 'lampa-vault-v1'
# Previously added torrents keep their ownership marker. Never retag existing tasks.
OWNER_TAGS = {TAG, 'lampa-nas-v1'}
PICK = 'lampa-choose'
KEY = secrets.token_bytes(32)
INSTANCE = secrets.token_hex(12)  # Public process ID, independent of playback signatures.
LOCK = threading.Lock()
USER = os.getenv('QBT_USER') or 'admin'
# Portainer 2.37 writes name=value directly to stack.env. A leading literal
# quote must not open a dotenv string. Remove only the transport prefix.


def web_password(value):
    return value[4:] if value.startswith('raw:') else value

PASSWORD = web_password(os.getenv('QBT_PASSWORD', ''))
VERSION = Path(__file__).with_name('VERSION').read_text().strip()
PLUGIN_FILE = Path(__file__).with_name('plugin.js')


def plugin():
    # Allow a read-only bind mount of plugin.js to be updated separately.
    config = dict(server=LAMPA_ORIGIN, origins=sorted(ORIGINS), preview=PREVIEW,
                  version=VERSION, zidoo=bool(ZIDOO_HOST and ZIDOO_SMB_ROOT), syncOrigin=SYNC_ORIGIN,
                  torrServerUrl=TORRSERVER_URL)
    js = PLUGIN_FILE.read_text()
    if js.count('/*NAS_V2_CONFIG*/null') != 1:
        raise ValueError('Incompatible plugin.js')
    return js.replace('/*NAS_V2_CONFIG*/null',json.dumps(config, separators=(',',':')))


PLAY_PATH = re.compile(r'/_nas/play/([0-9a-f]{40})/([0-9]{1,9})/([0-9a-f]{64})/[^/]+')
MEDIA = {'.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
         '.webm': 'video/webm', '.m4v': 'video/mp4', '.ts': 'video/mp2t',
         '.m2ts': 'video/mp2t', '.mov': 'video/quicktime', '.mpg': 'video/mpeg',
         '.mpeg': 'video/mpeg', '.wmv': 'video/x-ms-wmv'}
qbt = Client(USER, PASSWORD, PREVIEW)
q = qbt.call


def flags(row):
    return {t.strip() for t in row.get('tags','').split(',')}


def owned(row):
    h = row.get('hash','')
    return (HASH.fullmatch(h) and row.get('category') == CAT and not OWNER_TAGS.isdisjoint(flags(row))
            and Path(row['save_path']) == ROOT / h)


def get(h):
    check(isinstance(h,str) and HASH.fullmatch(h))
    rows = q('info?hashes=' + h)
    if not rows:
        return None
    check(len(rows) == 1 and rows[0]['hash'] == h and owned(rows[0]),
          'Раздача уже существует вне Lampa Vault. Ничего не изменено.')
    return rows[0]

def disk_free():
    # Never substitute the container filesystem for the media mount.
    try:
        return shutil.disk_usage(ROOT).free if ROOT.is_dir() else None
    except OSError:
        return None

DOWNLOADING = {'downloading','forcedDL','stalledDL','queuedDL','metaDL','forcedMetaDL','allocating'}


def remaining(t):
    size = max(0, t['size'])
    left = t.get('amount_left')
    if not isinstance(left, int) or not 0 <= left <= size:
        left = round(size * (1 - min(1, max(0, t['progress']))))
    return left

SEEDING = {'uploading','stalledUP','queuedUP','forcedUP'}
totals_cache = {}


def selection_totals(t, manifest=None, *, strict=False):
    # libtorrent may still report the old, completed selection as a seed.
    # Reuse the manifest already fetched for the library or open release.
    h = t['hash']
    stamp = (t.get('added_on'),t['state'],t['size'],t.get('total_size'),t['progress']==1)
    if manifest is None:
        cached = totals_cache.get(h)
        if not strict and cached and cached[0]==stamp and cached[1]>time.monotonic():
            return cached[2]
        if t['state'] not in SEEDING and t['progress']<1:
            return {}
        try:
            manifest = files(h)
        except (Issue, OSError):
            if strict:
                raise
            return {}
    size = left = 0
    for f in manifest:
        if f['priority']>0:
            size += f['size']
            if f['size'] and f['progress']<1:
                left += max(1,round(f['size']*(1-f['progress'])))
    fields = {}
    if left and (t['state'] in SEEDING or t['progress']==1 or size>t['size'] or not remaining(t)):
        fields = dict(size=size,left=left,progress=1-left/size)
        if t['state'] in SEEDING:
            fields['selectionStuck'] = True
    previous = totals_cache.get(h)
    if previous and previous[2] != fields:
        # A live file read can reveal a priority change made in WebUI while
        # the aggregate data (and therefore the library cache key) is unchanged.
        counts_cache.pop(h,None)
    totals_cache[h] = (stamp,time.monotonic()+(10 if fields else 120),fields)
    return fields


def pending_bytes(rows):
    return sum(row['left'] for row in rows if not row['pick'] and
               (row['state'] in DOWNLOADING or row.get('selectionStuck')))


def failure(t):
    # qBittorrent's raw error may contain a private path. Return only known codes.
    if t['state']=='missingFiles':
        return 'missing'
    if t['state']!='error':
        return None
    reason=str(t.get('error') or '').lower()
    if 'no space left' in reason or 'нет места' in reason or 'недостаточно места' in reason:
        return 'space'
    if 'quota exceeded' in reason or 'превышена квота' in reason:
        return 'quota'
    if 'permission denied' in reason or 'read-only file system' in reason or 'отказано в доступе' in reason:
        return 'access'
    return 'full' if disk_free()==0 else 'unknown'

STOPPED = {'stoppedDL','pausedDL','stoppedUP','pausedUP'}
DRAFT_WARNING = 'Проверьте раздачу в qBittorrent'
pending_starts = {}
CHANGED = 'Раздача изменилась. Откройте список заново.'


def card_key(t):
    keys = [k for k in flags(t) if k.startswith(('ln-tv-', 'ln-movie-'))]
    check(not keys or len(keys)==1 and re.fullmatch('ln-(movie|tv)-[0-9]{1,14}', keys[0]), CHANGED)
    return keys[0] if keys else ''


def task_id(t):
    return t['hash'], t.get('added_on'), card_key(t)


def composition(fs):
    rows = sorted((f['index'], f['name'], f['size']) for f in fs)
    check(len({row[0] for row in rows}) == len(rows), CHANGED)
    return hashlib.sha256(json.dumps(rows, separators=(',',':')).encode()).hexdigest()


def selected_ids(fs):
    return {f['index'] for f in fs if f['priority'] > 0}


def selection_proof(t, fs, stamp):
    # A signed snapshot avoids keeping one server-side token per live poll.
    data = [stamp, task_id(t), t['state'] in STOPPED, composition(fs),
            sorted((f['index'],f['priority']) for f in fs)]
    return hmac.digest(KEY, json.dumps(data).encode(), 'sha256').hex()


def check_proof(t, fs, d):
    stamp, proof = d.get('opened'), d.get('choice')
    check(type(stamp) is int and 0 <= time.monotonic()-stamp < 7200 and
          isinstance(proof, str) and proof.isascii() and
          hmac.compare_digest(proof, selection_proof(t, fs, stamp)), CHANGED)


def init_pending():
    # The draft itself is durable in qBittorrent (PICK). Once the user confirms
    # a selection the tag disappears, so preserve the exact retry separately.
    selections.clear()
    pending_starts.clear()
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS pending_starts(
            torrent TEXT PRIMARY KEY, added INTEGER, item TEXT NOT NULL,
            manifest TEXT NOT NULL, wanted TEXT NOT NULL)""")
        for h, added, key, digest, wanted in db.execute('SELECT torrent,added,item,manifest,wanted FROM pending_starts'):
            try:
                ids = json.loads(wanted)
                if isinstance(ids,list) and ids and all(type(i) is int for i in ids):
                    pending_starts[h] = ((h,added,key),digest,frozenset(ids))
            except ValueError:
                continue


def remember_start(t, digest, wanted):
    identity = task_id(t)
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute('INSERT OR REPLACE INTO pending_starts VALUES(?,?,?,?,?)',
                   (*identity,digest,json.dumps(sorted(wanted))))
    pending_starts[t['hash']] = (identity,digest,frozenset(wanted))


def forget_start(h):
    if h in pending_starts:
        with closing(sqlite3.connect(DB)) as db, db:
            db.execute('DELETE FROM pending_starts WHERE torrent=?',(h,))
        pending_starts.pop(h,None)


def mixed_selection(t):
    # Older clients could start a transfer before removing the draft tag.
    return PICK in flags(t) and (t['progress']>0 or t.get('completed',0)>0 or
            t['state'] in SEEDING | {'downloading','forcedDL','stalledDL','stoppedUP','pausedUP'} or
            (t['state']=='queuedDL' and t['size']>0))


def orphan_picker(t):
    # A picker can outlive Vault, or appear after the add response timed out.
    # An unclaimed PICK may only be explicitly reopened. Never auto-start it.
    if PICK not in flags(t) or mixed_selection(t):
        return False
    entry = selections.get(t['hash'])
    return not entry or entry['identity']!=task_id(t)


def visible(t):
    return PICK not in flags(t) or mixed_selection(t) or orphan_picker(t)


def snapshot(t):
    tags = flags(t)
    row = dict(failure=failure(t), hash=t['hash'], name=t['name'], state=t['state'], progress=t['progress'],
                addedOn=t.get('added_on') or 0,
                size=t['size'], left=remaining(t), speed=t['dlspeed'], pick=PICK in tags,
                key=next((x for x in tags if re.fullmatch('ln-(movie|tv)-[0-9]+', x)), ''))

    if t['state'] in ('metaDL','forcedMetaDL') and t.get('num_seeds') == t.get('num_leechs') == 0:
        row['noPeers'] = True
    if mixed_selection(t):
        row.update(pick=False, failure='draft', recoveryRequired=True)
    elif orphan_picker(t):
        row.update(pick=False, failure='picker', reopenSelection=True, left=0, size=0)
    pending = pending_starts.get(t['hash'])
    if pending:
        if PICK not in tags and t['state'] in STOPPED and pending[0]==task_id(t):
            row['startPending'] = True
        elif pending[0]!=task_id(t) or not t['state'].startswith('checking'):
            forget_start(t['hash'])
    return row

# The picker needs qBittorrent metadata, but the task is not a library entry
# until the selection is confirmed. Bind cancellation to this opening only.
selections = {}


def begin_selection(t, existing, restore=None, source_rev=None):
    h = t['hash']
    token = secrets.token_urlsafe(18)
    ready = files(h) if t['state'] in ('stoppedDL','pausedDL') else None
    selections[h] = dict(token=token, identity=task_id(t), expires=time.monotonic()+7200,
                         restore=restore, source_rev=source_rev, digest=composition(ready) if ready else None)
    return dict(hash=h, existing=existing, pick=True, selection=token)


def check_selection(t, d):
    current = selections.get(t['hash'])
    check(current and current['token']==d.get('selection') and current['identity']==task_id(t)
          and PICK in flags(t), 'Выбор уже закрыт или открыт на другом устройстве')
    return current


def add(d):
    blob = None
    args = {}
    restore = d.get('restore')
    source_rev = d.get('sourceRev')
    if 'archive' in d or 'restore' in d or 'sourceRev' in d:
        h = d.get('archive')
        check(isinstance(h, str) and HASH.fullmatch(h) and d.get('pick') is True)
        if 'restore' in d:
            check(set(d) == {'archive', 'pick', 'key', 'restore'} and isinstance(restore, dict)
                  and set(restore) == {'id', 'name', 'size'})
        else:
            check(set(d) == {'archive', 'pick', 'key', 'sourceRev'} and type(source_rev) is int)
        args['urls'] = 'magnet:?xt=urn:btih:' + h
    elif d.get('blob'):
        blob = base64.b64decode(d['blob'], validate=True)
        h = torrent_id(blob)
    else:
        h, args['urls'] = magnet(d.get('uri'))
    key = d.get('key') or ''
    check(isinstance(key,str) and (not key or re.fullmatch('ln-(movie|tv)-[0-9]{1,14}',key)))
    source = archives.find(DB,h)
    check(not source or source['key']==key, 'Раздача относится к другой карточке')
    if 'archive' in d:
        check(source and source['hidden'] != '*' and source['restorable'], 'Нет сохранённой публичной раздачи. Найдите другую.')
        if restore is not None:
            check(archives.same_file(source, restore['name'], restore['size'], restore['id']),
                  'Выбранного файла нет в сохранённой раздаче.')
        else:
            check(source_rev == source['sourceRev'], CHANGED)
    t = get(h)
    if t:
        check('archive' not in d, 'Раздача уже добавлена. Откройте список заново.')
        check(not key or card_key(t)==key, 'Раздача открыта в другой карточке')
        if PICK in flags(t):
            check(not mixed_selection(t), DRAFT_WARNING)
            entry = selections.get(h)
            check(not entry or entry['source_rev'] is None or entry['identity'] != task_id(t),
                  'Эта раздача уже открыта для выбора файлов.')
            return begin_selection(t, True)
        return dict(hash=h, existing=True, pick=False)
    if CAT not in q('categories'):
        q('createCategory', dict(category=CAT, savePath=str(ROOT)))
    # Parser sizes and magnet xl values are only hints. Both modes must wait
    # for the real file list; do not start an unbounded download in between.
    tags = [TAG, PICK] + ([key] if key else [])
    args.update(category=CAT, tags=','.join(tags), autoTMM='false', savepath=str(ROOT / h),
                useDownloadPath='false', stopped='true' if blob else 'false',
                stopCondition='None' if blob else 'MetadataReceived')
    q('add', args, blob)
    for _ in range(12):
        t = get(h)
        if t:
            check(card_key(t)==key and PICK in flags(t) and not mixed_selection(t), CHANGED)
            ticket = begin_selection(t, False, restore, source_rev)
            if d.get('pick') is not True:
                if selections[h]['digest']:
                    result = choose(t, dict(ticket, allFiles=True))
                    if result.get('pick'):
                        return dict(ticket, notice=result['notice'])
                    return dict(result,hash=h,existing=False,pick=False)
                ticket['allFiles'] = True
            return ticket
        time.sleep(.15)
    raise Issue('Добавление пока не подтверждено. Проверьте раздел «Скачанные».')


def files(h):
    return q('files?hash=' + h)


def bytes_needed(manifest, wanted):
    return sum(max(1,round(f['size']*(1-f['progress']))) for f in manifest
               if f['index'] in wanted and f['size']>0 and f['progress']<1)


class InsufficientSpace(Issue):
    pass


def check_space(t, needed):
    free = disk_free()
    check(free is not None, 'Не удалось прочитать папку загрузок на NAS.')
    others = [dict(snapshot(row),**selection_totals(row,strict=True)) for row in q('info?category=lampa')
              if owned(row) and visible(row) and row['hash']!=t['hash']]
    deficit = needed + pending_bytes(others) - free
    if deficit > 0:
        if deficit >= 1024**3:
            amount = f'{(deficit*10+1024**3-1)//1024**3/10:.1f} ГБ'.replace('.',',')
        elif deficit >= 1024**2:
            amount = f'{(deficit+1024**2-1)//1024**2} МБ'
        else:
            amount = f'{deficit} Б'
        raise InsufficientSpace('Недостаточно места для выбранных файлов. Освободите ещё ' + amount + ' на NAS.')


def confirmed_files(identity, digest, wanted, draft=False):
    # Re-read after the (potentially slow) budget query and each WebUI wait.
    h = identity[0]
    fs = files(h)
    t = get(h)
    check(t and task_id(t)==identity and (PICK in flags(t))==draft and
          composition(fs)==digest and selected_ids(fs)==wanted, CHANGED)
    if draft:
        check(t['state'] in ('stoppedDL','pausedDL') and not mixed_selection(t), DRAFT_WARNING)
    check_binding(t,fs)
    return t,fs


def verify_download(identity, digest, wanted, recover):
    h = identity[0]
    # qBittorrent publishes priorities before switching from upload to download.
    # Only an explicit choice/retry can wake a stale seed, never a library poll.
    for attempt in range(2):
        for n in range(5):
            t = get(h)
            check(t and task_id(t)==identity, CHANGED)
            check(PICK not in flags(t), DRAFT_WARNING)
            if t['state'] not in SEEDING and not t['state'].startswith(('stopped','paused')):
                break
            if n<4:
                time.sleep(.2)
        fs = files(h)
        check(composition(fs)==digest and selected_ids(fs)==wanted, CHANGED)
        result = dict(snapshot(t), **selection_totals(t,fs))
        if (attempt or not recover or not result.get('selectionStuck') or
                t.get('force_start') or t['state']=='forcedUP' or t['dlspeed']>0):
            break
        check_space(t,result['left'])
        # Recheck ownership, queue state and selection just before stopping.
        current,latest = confirmed_files(identity,digest,wanted)
        if (current['state']!=t['state'] or current.get('force_start') or current['dlspeed']>0
                or not selection_totals(current,latest).get('selectionStuck')):
            continue
        q('stop',dict(hashes=h))
        for n in range(8):
            current = get(h)
            check(current and task_id(current)==identity and PICK not in flags(current), CHANGED)
            if current['state'] in STOPPED:
                current,_ = confirmed_files(identity,digest,wanted)
                check(current['state'] in STOPPED, CHANGED)
                remember_start(current,digest,wanted)
                return start_selected(current,digest,wanted)
            if current['state'] not in SEEDING:
                break
            time.sleep(.15)
    return dict(ok=True, **{k:result[k] for k in ('state','progress','left','speed','selectionStuck','failure') if k in result})


def start_selected(t, digest, wanted):
    # Removal of the draft tag is irreversible from the picker's perspective.
    # A timeout here may mean qBittorrent already started. Never auto-retry.
    h = t['hash']
    identity = task_id(t)
    t, _ = confirmed_files(identity,digest,wanted)
    check(t['state'] in STOPPED, CHANGED)
    try:
        q('start', dict(hashes=h))
    except (Issue, OSError, http.client.HTTPException):
        return dict(ok=True, state=t['state'], startPending=True)
    try:
        result = verify_download(identity,digest,wanted,False)
    except (Unavailable, OSError, http.client.HTTPException):
        return dict(ok=True, state=t['state'], startPending=True)
    if result['state'] in STOPPED:
        result['startPending'] = True
    elif not result['state'].startswith('checking'):
        forget_start(h)
    return result


def check_native_history(source, actual):
    watched = set(map(int, history(source['hash'])))
    check(watched <= {f['id'] for f in source['videos']}, 'Не удалось сопоставить историю. Проверьте раздачу.')
    matched_ids = set()
    for old in source['videos']:
        matched = archives.match(actual, old)
        check(matched and matched['id'] not in matched_ids and
              (old['id'] not in watched or matched['id'] == old['id']),
              'Изменился порядок файлов. История сохранена, выберите другую раздачу.')
        matched_ids.add(matched['id'])


def video_ids(manifest):
    return sorted((dict(id=f['index'], name=f['name'], size=f['size'])
                   for f in manifest if video(f) and f['size'] > 0), key=lambda f:f['id'])


def validate_source(t, actual, source):
    check(len({v['id'] for v in actual}) == len(actual), 'Повторяющиеся номера файлов')
    keys = [x for x in flags(t) if re.fullmatch('ln-(movie|tv)-[0-9]+', x)]
    check(len(keys) <= 1, 'У раздачи несколько карточек. Проверьте метки в qBittorrent.')
    if source is None:
        return
    check(not source.get('damaged'), 'Повреждена запись раздачи. Проверьте архив Vault.')
    check(keys == [source['key']] and source['hash'] == t['hash'],
          'Раздача относится к другой карточке. Обновите список.')
    if source['torrserverArchive']:
        check_native_history(source, actual)
    else:
        check([archives.identity(f) for f in source['videos']] == actual,
              'Список файлов изменился. История сохранена, проверьте раздачу.')


def check_binding(t, manifest):
    source = archives.find(DB, t['hash'])
    validate_source(t, video_ids(manifest), source)
    return source


def checked_files(t):
    manifest = files(t['hash'])
    check_binding(t, manifest)
    return manifest


def check_restored_manifest(source, t, manifest, restore, ids):
    # A re-created magnet must select the same file even if the user's
    # qBittorrent naming convention has changed since deletion.
    actual = video_ids(manifest)
    if source.get('torrserverArchive'):
        # TorrServer reports only the played files and uses different indices.
        # Never move an existing history entry to a different file.
        target = archives.match(actual, restore)
        valid = target and ids == [target['id']]
    else:
        valid = ids == [restore['id']] and [archives.identity(v) for v in source['videos']] == actual
    check(source['key'] == snapshot(t)['key'] and
          len({f['index'] for f in manifest}) == len(manifest) and valid,
          'Список файлов изменился. Откройте раздачу заново.')


def apply_priorities(identity, digest, active, groups, initial):
    # qBittorrent has no compare-and-set. If a batch partly succeeded, show
    # what the same task now contains instead of compensating on a new one.
    h = identity[0]
    expected = active.copy()
    wrote = False
    try:
        current, fs = confirmed_files(identity,digest,active,initial)
        check(current['state'] not in ('error','missingFiles','moving'), CHANGED)
        for group, pr in groups:
            group = sorted(group)
            for i in range(0,len(group),200):
                batch = group[i:i+200]
                wrote = True
                q('filePrio',dict(hash=h,id='|'.join(map(str,batch)),priority=pr))
                if pr:
                    expected.update(batch)
                else:
                    expected.difference_update(batch)
                for _ in range(10):
                    if selected_ids(files(h)) == expected:
                        break
                    time.sleep(.15)
                current,fs = confirmed_files(identity,digest,expected,initial)
                check(current['state'] not in ('error','missingFiles','moving'), CHANGED)
        return current,fs
    except (Issue,OSError,http.client.HTTPException) as cause:
        if not wrote:
            raise
        report = 'Проверьте выбор файлов в qBittorrent.'
        try:
            fs = files(h)
            current = get(h)
            if current and task_id(current)==identity and composition(fs)==digest:
                selected = selected_ids(fs)
                report = f'Добавлено файлов: {len(selected-active)}. Снято: {len(active-selected)}.'
        except (Issue,OSError,http.client.HTTPException):
            pass
        raise Issue('Выбор не подтверждён. '+report+' Откройте список заново.') from cause


def choose(t,d):
    if d.get('allFiles') is not True:
        return apply_choice(t,d)
    opening = check_selection(t,d)
    if opening['source_rev'] is not None:
        # A saved release has an interactive confirmation, even for all files.
        # Keep its token so Back can discard the empty draft on failure.
        return apply_choice(t,d)
    # No interactive picker will remain open after a failed automatic start.
    # Release only this request's token; leave PICK visible for safe recovery.
    try:
        return apply_choice(t,d)
    except (Issue, OSError, http.client.HTTPException, sqlite3.Error):
        selections.pop(t['hash'],None)
        raise


def apply_choice(t,d):
    identity = task_id(t)
    h = identity[0]
    initial = PICK in flags(t)
    if initial or d.get('selection'):
        opening = check_selection(t,d)
        check(opening['expires']>time.monotonic(), CHANGED)
        check(t['state'] in ('stoppedDL','pausedDL'),
              'Дождитесь получения списка файлов и остановки раздачи')
    fs = files(h)
    digest = composition(fs)
    restore = d.get('restore')
    if initial:
        check(restore==opening['restore'] and digest==opening['digest'], CHANGED)
    else:
        check_proof(t,fs,d)
    saved = check_binding(t,fs)
    from_archive = initial and opening['source_rev'] is not None
    if from_archive:
        check(saved and saved['sourceRev'] == opening['source_rev'] and saved['restorable'], CHANGED)
        check(public_btih(t), 'Не удалось подтвердить публичную раздачу. Найдите другую.')
    all_ids = {f['index'] for f in fs}
    full = d.get('allFiles') is True
    check(not full or (initial and restore is None))
    ids = list(all_ids) if full else d.get('ids')
    check(isinstance(ids, list) and ids and all(type(i) is int for i in ids))
    wanted = set(ids)
    check(wanted <= all_ids and any(f['index'] in wanted and video(f) for f in fs),
          'Выберите хотя бы один видеофайл')
    active = selected_ids(fs)
    if restore is not None:
        check(isinstance(restore, dict) and set(restore) == {'id', 'name', 'size'} and
              saved and saved['restorable'] and len(ids) == 1 and
              archives.same_file(saved, restore['name'], restore['size'], restore['id']),
              'Список файлов изменился. Откройте раздачу заново.')
        check_restored_manifest(saved, t, fs, restore, ids)
    groups = [(wanted - active, 1)]
    if initial:
        groups.append((active - wanted, 0))
    else:
        wanted |= active
    restart = not initial and wanted!=active and t['state'] in STOPPED
    if initial or wanted!=active or t['state'] in STOPPED:
        try:
            check_space(t,bytes_needed(fs,wanted))
        except InsufficientSpace as exc:
            if full:
                return dict(pick=True,notice=str(exc))
            raise
    counts_cache.pop(h,None)
    totals_cache.pop(h,None)
    current,_ = apply_priorities(identity,digest,active,groups,initial)
    if not initial:
        if restart and current['state'] in STOPPED:
            remember_start(current,digest,wanted)
            return start_selected(current,digest,wanted)
        return verify_download(identity,digest,wanted,wanted!=active)
    # Write the retry marker before removing PICK. A lost reply can only be
    # retried explicitly and against the same card and exact file selection.
    remember_start(current,digest,wanted)
    confirmed_files(identity,digest,wanted,True)
    try:
        q('removeTags', dict(hashes=h, tags=PICK))
    except (Unavailable,OSError,http.client.HTTPException):
        current = get(h)
        if not current or PICK in flags(current):
            raise
    for _ in range(10):
        current = get(h)
        check(current and task_id(current)==identity, CHANGED)
        if PICK not in flags(current):
            break
        check(current['state'] in STOPPED, DRAFT_WARNING)
        time.sleep(.15)
    else:
        raise Issue('Метка выбора ещё не снята. Проверьте раздачу в qBittorrent.')
    selections.pop(h,None)
    current,final = confirmed_files(identity,digest,wanted)
    check(current['state'] in STOPPED, DRAFT_WARNING)
    result = start_selected(current,digest,wanted)
    if not full or from_archive:
        mirror_source(current,final,archives.find(DB,h))
    return result


def video(f):
    return Path(f['name']).suffix.lower() in MEDIA


def ticket(h, i):
    return hmac.digest(KEY, (h + '/' + str(i)).encode(), 'sha256').hex()


def stream(h, i, sig):
    rel = stream_path(h, i, sig)
    return '/_nas_file/' + h + '/' + quote(str(rel)), MEDIA[rel.suffix.lower()]


def stream_path(h, i, sig):
    check(hmac.compare_digest(sig, ticket(h,i)))
    t = get(h)
    check(t and PICK not in flags(t) and t['state'] not in ('error','missingFiles','moving'))
    f = next((f for f in checked_files(t) if f['index']==i), None)
    check(f and video(f) and f['progress']==1 and f['priority'] > 0)
    return media_path(h, f)


def media_path(h, f):
    rel = Path(f['name'])
    check(not rel.is_absolute() and '..' not in rel.parts and '\\' not in f['name'])
    full = ROOT / h / rel
    check(full.resolve() == full and full.is_file() and full.stat().st_size == f['size'],
          'Файл ещё не перемещён в каталог загрузок')
    check(os.access(full, os.R_OK), 'Нет доступа к файлу')
    return rel

# Count only selected video files that the NAS can actually serve.
counts_cache = {}


def playable(t, f):
    if (t['state'] in ('error','missingFiles','moving') or PICK in flags(t)
            or not video(f) or f['progress'] != 1 or f['priority'] <= 0):
        return False
    try:
        media_path(t['hash'], f)
        return True
    except (Issue, OSError, RuntimeError):
        return False


def online_enabled():
    return not PREVIEW and TORRSERVER_MODE in ('lampa','custom')


def online_candidate(t, f, key):
    return (online_enabled()
            and key.startswith(('ln-tv-', 'ln-movie-')) and PICK not in flags(t)
            and t['state'] in ('downloading', 'forcedDL', 'stalledDL', 'queuedDL')
            and video(f) and f['priority'] > 0 and f['size'] > 0 and 0 <= f['progress'] < 1)


def stream_identity(key, h, f, session):
    return json.dumps(['online', key, h, f['index'], f['name'], f['size'], session]).encode()


def online_ticket(key, h, f, session):
    # This proof only authorizes timeline reports. It cannot open /play or SMB.
    identity = stream_identity(key, h, f, session)
    proof = hmac.digest(KEY, identity, 'sha256')
    store.remember_stream(DB, hashlib.sha256(proof + identity).digest())
    return proof.hex()


def public_btih(t):
    h = t['hash']
    props = q('properties?hash=' + h)
    privacy = [props[k] for k in ('private','is_private') if isinstance(props, dict) and k in props]
    if any(value is True for value in privacy):
        return False
    if not privacy or any(value is not False for value in privacy):
        return None
    # Never forward WebUI links, trackers with passkeys or web seeds to Lampa.
    # For hybrids use the actual v1 info hash. A truncated v2 hash is not a BTIH.
    v1 = t.get('infohash_v1')
    if v1 is None:
        v1, _ = magnet(t.get('magnet_uri'))
    return isinstance(v1, str) and v1.lower() == h


def check_streamable(t, f, key):
    check(online_candidate(t, f, key) or (online_enabled() and is_saved_extra(t, f)),
          'Состояние загрузки изменилось. Проверьте серию.')
    check(public_btih(t), 'Для этой раздачи просмотр через TorrServer недоступен.')


def online(t, d, archived_file=None):
    h, i = t['hash'], d.get('id')
    playback_tag(d)
    key = t['key'] if archived_file else snapshot(t)['key']
    check(type(i) is int and i >= 0 and key == d.get('key') and type(d.get('size')) is int)
    f = archived_file or next((f for f in checked_files(t) if f['index'] == i), None)
    check(f and f['name'] == d.get('name') and f['size'] == d.get('size'),
          'Список файлов изменился. Откройте серию заново.')
    if archived_file:
        check(online_enabled() and t['restorable'], 'Найдите другую раздачу для просмотра.')
    else:
        if playable(t, f):
            return dict(ready=True)
        check_streamable(t, f, key)
    return dict(link='magnet:?xt=urn:btih:' + h, proof=online_ticket(key, h, f, d['session']),
                history=history(h))


def is_saved_extra(t, f):
    if f['priority'] != 0 or PICK in flags(t) or PREVIEW:
        return False
    src = archives.find(DB, t['hash'])
    return (f['index'], f['name'], f['size']) in saved_extras(src,snapshot(t)['key'])


def prefer_source(t, d):
    # Episode parsing belongs to the client. Verify the same file can still be
    # played here, without issuing a new stream grant or recording a view.
    check(set(d) == {'hash','key','season','quality','id','name','size'})
    h, key, season, quality = d['hash'], d['key'], d['season'], d['quality']
    check(isinstance(key, str) and re.fullmatch('ln-tv-[1-9][0-9]{0,13}', key))
    check(type(season) is int and 1 <= season <= 999)
    check(quality in ('','480p','576p','720p','1080p','1440p','2160p','4320p'))
    check(type(d['id']) is int and d['id'] >= 0 and type(d['size']) is int and d['size'] > 0)
    if t:
        check(PICK not in flags(t) and card_key(t) == key, CHANGED)
        f = next((f for f in checked_files(t) if f['index'] == d['id']), None)
        check(f and video(f) and f['name'] == d['name'] and f['size'] == d['size'], CHANGED)
        if not playable(t, f):
            check_streamable(t, f, key)
    else:
        source = archives.find(DB, h)
        check(source and source['key'] == key and source['restorable'] and online_enabled()
              and archives.same_file(source, d['name'], d['size'], d['id']) and video(d), CHANGED)
    store.prefer_source(DB, key, season, h, quality)
    return dict(ok=True)


def init_history():
    store.init_history(DB, SYNC_ORIGIN)
    archives.init(DB)
    privacy_retry.clear()
    init_pending()


def history(h):
    return store.history(DB, h)


def season_number(h):
    return store.season_number(DB, h)


def library_metadata(hashes, summary=False):
    return store.library_metadata(DB, hashes, summary)


def card_metadata(row, metadata=None):
    # A hash can be retagged in qBittorrent. Never project preferences from a
    # different title onto that hash, including in scoped list responses.
    h = row['hash']
    data = dict((metadata if metadata is not None else library_metadata([h]))[h])
    choices = data.pop('_preferences', {}).get(row['key'])
    if choices:
        data['preferredSeasons'] = choices
    return data


def playback_tag(d):
    session, episode = d.get('session'), d.get('episode')
    check(type(session) is int and 0 <= session < 1000000000)
    check(episode is None or (type(episode) is int and 0 <= episode <= 9999))
    return 'session=%d episode=%s' % (session,episode if episode is not None else '-')


def playback_event(d):
    tag = playback_tag(d)
    check(d.get('event') in ('launch','visible','empty'))
    check(type(d.get('listener')) is bool)
    check(all(type(d.get(k)) is int and 0 <= d[k] <= 100000000 for k in ('file','count','tracked','updates')))
    check(0 < d['count'] and d['tracked'] <= d['count'])
    print('NAS playback',d['event'],tag,'file',d['file'],'items',d['count'],'tracked',d['tracked'],
          'listener',int(d['listener']),'updates',d['updates'],flush=True)
    return dict(ok=True)


def progress(t, d, *, zidoo=False, expected_name=None, archived_file=None):
    report = d.get('report')
    tag = 'source=zidoo' if zidoo else ''
    if report is not None:
        check(d.get('action')=='save' and not zidoo)
        check(isinstance(report,dict) and report.get('source') in ('timeline','handler','view'))
        tag = playback_tag(report)+' source='+report['source']

    h = t['hash']
    i, rev = d.get('id'), d.get('rev')
    check(type(i) is int and i>=0 and type(rev) is int and rev>=0)
    check(PICK not in flags(t))
    f = archived_file or next((f for f in checked_files(t) if f['index']==i),None)
    if expected_name is not None:
        check(f and f['name']==expected_name)
    saved = bool(archived_file) or (f and is_saved_extra(t, f))
    if report is not None and 'online' in report:
        proof = report['online']
        check(online_enabled() and f and video(f) and (saved or f['priority'] > 0)
              and (not archived_file or t['restorable'])
              and isinstance(proof, str) and re.fullmatch('[a-f0-9]{64}', proof),
              'Сеанс TorrServer больше недоступен')
        key = t['key'] if archived_file else snapshot(t)['key']
        identity = stream_identity(key, h, f, report['session'])
        token = bytes.fromhex(proof)
        check(store.valid_stream(DB, hashlib.sha256(token + identity).digest()),
              'Сеанс TorrServer больше недоступен')
        if not hmac.compare_digest(token, hmac.digest(KEY, identity, 'sha256')):
            # A grant issued before restart must never beat another device's exit.
            report = dict(report, retry=True)
        tag += ' via=torrserver'
    elif saved:
        check(not zidoo and report is None and d.get('action') in ('done','reset'),
              'Для сохранения позиции нужен сеанс TorrServer')
    else:
        check(f and playable(t,f), 'Файл недоступен')
    return store.save(DB, h, i, rev, d, report, zidoo, tag)

# Only the server can supply the Zidoo source. No polling URL comes from a client.
ZIDOO_HOST = os.getenv('ZIDOO_HOST', '').strip()
ZIDOO_SMB_ROOT = os.getenv('ZIDOO_SMB_ROOT', '').strip().rstrip('/')
ZIDOO_CONTROL = threading.Lock()
ZIDOO_OPENING = threading.Lock()
ZIDOO_OPENING_HASH = None
ZIDOO_WAKE = threading.Event()
ZIDOO_NEXT_WAKE = 0
INTERVAL=int(os.getenv('ZIDOO_INTERVAL','10'))
if not 5<=INTERVAL<=60:
    raise ValueError('ZIDOO_INTERVAL must be 5..60')
ZIDOO_STATE = 'disabled'


def zidoo_status(host):
    return zidoo_request(host, '/ZidooVideoPlay/getPlayStatus')


def smb_enabled():
    return bool(ZIDOO_HOST and ZIDOO_STATE not in ('disabled','invalid_host')
                and ZIDOO_SMB_ROOT.startswith('/mnt/smb/') and '..' not in Path(ZIDOO_SMB_ROOT).parts)


def smb_key(path, previous=None):
    prefix = ZIDOO_SMB_ROOT + '/'
    if not smb_enabled() or not path.startswith(prefix):
        return None
    h, _, name = path[len(prefix):].partition('/')
    if not HASH.fullmatch(h) or not name:
        return None
    if previous and previous[0]==path:
        return previous[1]
    with LOCK:
        t = get(h)
        if t:
            matches = [f for f in checked_files(t) if f['name'] == name]
            if len(matches) == 1 and playable(t, matches[0]):
                return h, matches[0]['index']
    return None


def zidoo_open(d):
    global ZIDOO_OPENING_HASH
    check(smb_enabled(), 'Проверьте настройки Zidoo на NAS')
    url = d.get('url')
    m = isinstance(url,str) and PLAY_PATH.fullmatch(url)
    check(m and hmac.compare_digest(m[3], ticket(m[1],int(m[2]))), 'Обновите список файлов NAS')
    h, i = m[1], int(m[2])
    check(ZIDOO_OPENING.acquire(False), 'Zidoo уже открывает видео')
    try:
        with ZIDOO_CONTROL:
            with LOCK:
                t = get(h)
                f = t and next((v for v in checked_files(t) if v['index']==i),None)
                check(f and playable(t,f), 'Файл недоступен')
                path = ZIDOO_SMB_ROOT + '/' + h + '/' + str(media_path(h,f))
                ZIDOO_OPENING_HASH = h
            try:
                video = open_smb(ZIDOO_HOST, path, zidoo_request, zidoo_status)
                if ACTIVE_TRACKER:
                    ACTIVE_TRACKER.finish()
                with LOCK:
                    saved = history(h).get(str(i), {})
                # Another cut of this episode may already have been watched.
                # The hint is limited to this launch and never resets storage.
                replay = d.get('replay') is True
                if ACTIVE_TRACKER:
                    ACTIVE_TRACKER.begin((h,i), path, saved, replay=replay)
                ZIDOO_WAKE.set()
                seek_smb(ZIDOO_HOST, video, saved, replay or d.get('restart') is True, zidoo_request)
                print('NAS Zidoo SMB opened file',i,flush=True)
                return dict(ok=True)
            except (OSError, http.client.HTTPException, ValueError):
                raise Issue('Проверьте подключение к Zidoo и доступ к SMB')
    finally:
        with LOCK:
            ZIDOO_OPENING_HASH = None
        ZIDOO_OPENING.release()


def zidoo_point(data, previous=None):
    if data['status'] == 806:
        return None
    v = data.get('video')
    check(isinstance(v, dict))
    path = v.get('path')
    if not isinstance(path, str):
        return None
    m = PLAY_PATH.fullmatch(path[len(LAMPA_ORIGIN):] if path.startswith(LAMPA_ORIGIN + '/') else path)
    if m:
        h, i = m[1], int(m[2])
        if not hmac.compare_digest(m[3], ticket(h, i)):
            return None
    else:
        key = smb_key(path, previous)
        if not key:
            return None
        h, i = key
    pos, length = v.get('currentPosition'), v.get('duration')
    if v.get('status') == 0 and pos == length == 0:
        return (h, i), 0, 0, False
    check(type(pos) is int and type(length) is int and 0 <= pos <= length <= 604800000 and length >= 1000)
    # A pause, initial buffering or stop must not clear an existing position.
    return (h, i), pos // 1000, length // 1000, type(v.get('status')) is int and v['status'] == 1


def save_zidoo(h, point, expected_name):
    t = get(h)
    check(t)
    return progress(t, point, zidoo=True, expected_name=expected_name)


def new_tracker():
    return Tracker(LOCK, ZIDOO_SMB_ROOT, zidoo_point, history,
                   partial(store.checkpoint, DB), save_zidoo, INTERVAL)

# Only the worker owns a live tracker. A player return on the same file
# can arrive between two polls, after Zidoo has already closed.
ACTIVE_TRACKER = None


def sync_before_return(d):
    tracker = ACTIVE_TRACKER
    key = (d.get('hash'),d.get('id'))
    if not tracker or tracker.key != key or d.get('action')!='save':
        return
    report = d.get('report')
    if not isinstance(report,dict) or report.get('retry') or report.get('source') not in ('handler','timeline','view'):
        return
    playback_tag(report)
    with ZIDOO_CONTROL:
        if tracker is ACTIVE_TRACKER and tracker.key == key:
            try:
                tracker.observe(zidoo_status(ZIDOO_HOST))
            except (Issue, OSError, http.client.HTTPException, ValueError, sqlite3.Error):
                # A failed read is not an exit and must not block ViMu.
                print('NAS Zidoo status unavailable on player return',flush=True)


def zidoo_worker(host):
    global ZIDOO_STATE, ACTIVE_TRACKER
    tracker = ACTIVE_TRACKER = new_tracker()
    # Native SMB playback survives a server restart. HTTP tickets do not.
    # Only a configured SMB player needs discovery outside an explicit launch.
    discover = smb_enabled() and not PREVIEW
    failures=idle=0
    delay=0 if discover else None
    while True:
        if ZIDOO_WAKE.wait(delay):
            idle=failures=0
        ZIDOO_WAKE.clear()
        try:
            with ZIDOO_CONTROL:
                state=tracker.observe(zidoo_status(host))
            failures=0
            idle=idle+1 if state=='idle' else 0
            # One grace sample covers the gap between consecutive episodes.
            delay=INTERVAL
            if idle>=2:
                delay=60 if discover else None
        except Exception as exc:
            state='unavailable'
            failures+=1
            delay=min(120,INTERVAL*(2**min(failures,4)))
            if failures>=4:
                delay=120 if discover else None
                with ZIDOO_CONTROL:
                    tracker.clear()
            if ZIDOO_STATE!=state:
                print('NAS Zidoo unavailable',type(exc).__name__,flush=True)
        if state!=ZIDOO_STATE and state!='unavailable':
            print('NAS Zidoo',state,flush=True)
        ZIDOO_STATE=state


def wake_zidoo(address):
    # Caller holds LOCK. Range requests must not defeat the worker's backoff.
    global ZIDOO_NEXT_WAKE
    if not ZIDOO_HOST or address!=ZIDOO_HOST or ZIDOO_STATE not in ('idle','unavailable'):
        return
    now = time.monotonic()
    if now >= ZIDOO_NEXT_WAKE:
        ZIDOO_NEXT_WAKE = now + (120 if ZIDOO_STATE=='unavailable' else INTERVAL)
        ZIDOO_WAKE.set()


def start_zidoo():
    global ZIDOO_STATE
    if not ZIDOO_HOST:
        return
    try:
        addr = ipaddress.IPv4Address(ZIDOO_HOST)
        if not (addr.is_private and not (addr.is_loopback or addr.is_reserved or
                addr.is_unspecified or addr.is_link_local)):
            raise ValueError()
    except ValueError:
        ZIDOO_STATE = 'invalid_host'
        print('NAS Zidoo invalid host', flush=True)
        return
    ZIDOO_STATE = 'idle'
    threading.Thread(target=zidoo_worker, args=(str(addr),), daemon=True, name='zidoo').start()


privacy_retry = {}


def mirror_source(t, manifest, source):
    """Keep a validated mirror, retrying incomplete WebUI properties with backoff."""
    key = snapshot(t)['key']
    videos = video_ids(manifest)
    validate_source(t, videos, source)
    if PREVIEW or PICK in flags(t) or not key or not videos:
        return source
    h = t['hash']
    selected = selected_ids(manifest)
    same = (source and not source['torrserverArchive'] and source['addedOn'] == (t.get('added_on') or 0)
            and not selected.intersection(archives.hidden_ids(source)))
    retry, delay = privacy_retry.get(h, (0, 0))
    if same and (not source['unverified'] or retry > time.monotonic()):
        return source
    if not all(archives.valid_name(f['name'],4096) for f in videos):
        return source
    if not (t.get('infohash_v1') or t.get('magnet_uri')):
        return source
    try:
        public = public_btih(t)
    except (Issue, OSError, http.client.HTTPException):
        public = None
    if public is None:
        if same:
            delay = min(900, max(10, delay * 2))
            privacy_retry[h] = (time.monotonic() + delay, delay)
            return source
    else:
        privacy_retry.pop(h,None)
    try:
        archives.mirror(DB, t, key, videos, source, public, selected)
        return archives.find(DB,t['hash'])
    except sqlite3.Error:
        print('Vault source snapshot deferred', flush=True)
        return None


def remember_native(d):
    check(SYNC_ORIGIN and online_enabled(), 'Сохранение источников отключено')
    h = d.get('hash')
    check(isinstance(h,str) and HASH.fullmatch(h))
    incoming = archives.native_files(d, video)
    previous = archives.find(DB,h)
    t = get(h)
    if t:
        check(visible(t) and PICK not in flags(t) and snapshot(t)['key']==d['key'] and public_btih(t))
        previous = mirror_source(t, files(h), previous)
        check(previous and not previous['torrserverArchive'])
    # An external event never upgrades a private or unverified qBittorrent record.
    check(not previous or previous['restorable'])
    result = archives.native(DB,d,incoming,previous)
    counts_cache.pop(h,None)
    return result


def saved_extras(source, key):
    """Keep the other episodes accessible after restoring one file."""
    if not source or not source['restorable'] or PREVIEW or source['key'] != key:
        return {}
    return {(f['id'], f['name'], f['size']): dict(archived=True, online=online_enabled(), size=f['size'])
            for f in archives.linked(source) if source['archivedAt'] or f.get('lastUsed')}


def with_counts(t, metadata=None, source=None):
    data = snapshot(t)
    h = t['hash']
    if source and (source.get('damaged') or source['key'] != data['key']):
        return dict(data, failure='binding', history={}, historyRev=0)
    data.update(card_metadata(data, metadata))
    if PICK in flags(t) or t['state'] in ('metaDL','forcedMetaDL','allocating','checkingResumeData'):
        data.update(history={}, historyRev=0)
        return archives.decorate(data,source)
    series = data['key'].startswith('ln-tv-')
    stamp = (t.get('added_on'), data['key'], bool(data['history']), series, t['progress'],
             t['size'], t['state'], source and source['sourceRev'])
    saved = counts_cache.get(h)
    if saved and saved[0] == stamp and saved[1] > time.monotonic() and not (source and source['unverified']):
        data.update(saved[2])
    else:
        try:
            manifest = files(h)
            source = mirror_source(t, manifest, source)
            all_videos = [f for f in manifest if video(f)]
            videos = [f for f in all_videos if f['priority'] > 0]
            ready = [playable(t,f) for f in videos]
            stats = dict(total=len(videos), ready=sum(ready))
            stats.update(selection_totals(t,manifest))
            if not series and len(videos) < len(all_videos):
                stats['moreVideos'] = True
            # The next episode may be in a different, still downloading release.
            if data['history'] or series:
                stats['tracks'] = [dict(id=f['index'],name=f['name'],ready=ok,
                                        online=online_candidate(t,f,data['key']) and (not source or source['restorable'])) for f,ok in zip(videos,ready)]
            if (series or source and (source['archivedAt'] or any(v.get('lastUsed') for v in source['videos']))) and not PREVIEW and len(all_videos)>len(videos):
                extras = saved_extras(source, data['key'])
                stats['extras'] = [dict(id=f['index'], name=f['name'],
                                        **extras.get((f['index'], f['name'], f['size']), {}))
                                   for f in all_videos if f['priority']==0]
            data.update(stats)
            ttl = 120 if stats['total'] and stats['ready'] == stats['total'] and not stats.get('left') else 10
            counts_cache[h] = (stamp, time.monotonic()+ttl, stats)
        except (Issue, urllib.error.HTTPError) as exc:
            counts_cache.pop(h, None)
            if source:
                # Never present history on an unverified live manifest.
                return dict(snapshot(t), history={}, historyRev=0,
                            failure='offline' if isinstance(exc,Unavailable) else 'binding')
    return archives.decorate(data,source)


def cancel_metadata(h, t, d):
    # Different from deleting a manifest: an empty task has no files to review.
    # Do not let a stale dialog cancel a later download of the same magnet.
    key, added = d.get('key'), d.get('addedOn')
    check(d.get('confirm') is True and type(added) is int and added > 0)
    check(isinstance(key, str) and re.fullmatch('ln-(movie|tv)-[1-9][0-9]{0,13}', key))

    def empty(row):
        return (row and owned(row) and PICK not in flags(row)
                and {x for x in flags(row) if x.startswith(('ln-tv-', 'ln-movie-'))} == {key}
                and row.get('added_on') == added and row['state'] in ('metaDL', 'forcedMetaDL')
                and row['size'] == row['progress'] == row.get('completed', 0) == 0
                and row.get('downloaded', 0) == 0)
    check(empty(t) and files(h) == [] and empty(get(h)),
          'Состояние загрузки изменилось. Откройте раздачу заново.')
    return remove_empty(h)


def discard(h, t, d):
    check(d.get('confirm') is True, 'Подтвердите удаление незавершённого выбора')
    entry = check_selection(t, d)
    check(not mixed_selection(t), DRAFT_WARNING)
    check(PICK in flags(t) and t['state'] in ('stoppedDL','pausedDL','metaDL','forcedMetaDL','queuedDL','error') and t['progress']==0
          and t.get('completed',0)==0, 'Можно убрать только остановленную задачу без скачанных данных')
    fs = files(h)
    check(entry['digest'] in (None,composition(fs)), CHANGED)
    check(not any(f['progress']>0 for f in fs), 'В раздаче уже есть загруженные файлы')
    # Re-check after the file query in case another client started it.
    current = get(h)
    check(current and PICK in flags(current) and not mixed_selection(current)
          and current['state']==t['state'] and current['progress']==0
          and current.get('completed',0)==0 and current.get('added_on')==t.get('added_on'),
          'Задача изменилась. Обновите список.')
    check_selection(current,d)
    return remove_empty(h)


def remove_empty(h):
    q('delete', dict(hashes=h, deleteFiles='false'))
    forget_start(h)
    totals_cache.pop(h, None)
    selections.pop(h, None)
    counts_cache.pop(h, None)
    for _ in range(12):
        if not get(h):
            return dict(ok=True)
        time.sleep(.15)
    raise Issue('Клиент ещё не подтвердил удаление. Обновите список.')


def expire_selections():
    # A closed WebView or a lost response may prevent the explicit Back request.
    # No polling of qBittorrent when there is no abandoned picker.
    with LOCK:
        expired = [(h, entry['token']) for h, entry in selections.items() if entry['expires']<=time.monotonic()]
    for h, token in expired:
        with LOCK:
            if not selections.get(h) or selections[h]['token']!=token:
                continue
            try:
                t = get(h)
                if t:
                    discard(h,t,dict(confirm=True,selection=token))
                selections.pop(h,None)
            except Unavailable:
                continue
            except Issue:
                # Fail closed for changed tasks, including anything with data.
                selections.pop(h,None)
            except Exception as e:
                print('NAS picker cleanup',type(e).__name__,flush=True)


def picker_worker():
    while True:
        time.sleep(300)
        expire_selections()

# Bind a single-use confirmation to the reviewed tasks and their exact file lists.
reviews = {}


def delete_targets(key, hashes, card=False):
    check(isinstance(key, str) and re.fullmatch(r'ln-(movie|tv)-[0-9]{1,14}|hash-[0-9a-f]{40}', key))
    check(isinstance(hashes, list) and hashes and (card or len(hashes)==1), 'Выберите одну раздачу')
    check(all(isinstance(h,str) and HASH.fullmatch(h) for h in hashes))
    check(len(set(hashes)) == len(hashes))
    if card:
        # A picker on another device must never be included in a card deletion.
        rows = [t for t in q('info?category=lampa') if owned(t) and PICK not in flags(t)
                and (snapshot(t)['key'] or 'hash-'+t['hash']) == key]
    else:
        rows = q('info?hashes=' + hashes[0])
    by_hash = {t['hash']:t for t in rows}
    check(set(by_hash)==set(hashes), 'Список загрузок изменился. Откройте карточку заново.')
    result = []
    for h in hashes:
        t = by_hash[h]
        check(not mixed_selection(t), DRAFT_WARNING)
        check(owned(t) and PICK not in flags(t) and (snapshot(t)['key'] or 'hash-'+h)==key,
              'Можно удалить только загрузки этой карточки, добавленные через Lampa Vault')
        check(sum(bool(re.fullmatch('ln-(movie|tv)-[0-9]+', tag)) for tag in flags(t)) <= 1,
              'У раздачи несколько карточек. Проверьте метки в qBittorrent.')
        check(ZIDOO_OPENING_HASH != h and
              (not ACTIVE_TRACKER or not ACTIVE_TRACKER.key or ACTIVE_TRACKER.key[0] != h),
              'Сначала остановите воспроизведение на Zidoo')
        check(t['state'] not in ('moving','allocating','checkingResumeData'), 'Дождитесь окончания обработки файлов')
        base = ROOT / h
        check(base.resolve()==base, 'Проверьте путь загрузки')
        manifest = []
        for f in files(h):
            rel = Path(f['name'])
            check(not rel.is_absolute() and rel.parts and '..' not in rel.parts and chr(92) not in f['name'])
            path = base / rel
            check(path.resolve()==path, 'Обнаружена символическая ссылка')
            manifest.append(dict(id=f['index'],name=f['name'],size=f['size'],video=video(f),
                                 priority=f['priority'],progress=f['progress']))
        check(manifest,'Список файлов пока недоступен. Дождитесь метаданных раздачи.')
        actual = sorted((archives.identity(f) for f in manifest if f['video'] and f['size']>0),
                        key=lambda f:f['id'])
        validate_source(t, actual, archives.find(DB, h))
        result.append(dict(t,manifest=sorted(manifest,key=lambda f:f['id'])))
    return result


def signature(t):
    # A download can advance while the viewer reads the list.
    return (t['hash'], t.get('added_on'), t['name'], PICK in flags(t),
            tuple((f['id'],f['name'],f['size'],f['priority']) for f in t['manifest']))


def downloaded_size(task):
    return sum(round(f['size'] * f['progress']) for f in task['manifest'])


def review_delete(d):
    key, hashes = d.get('key'), d.get('hashes')
    check(d.get('scope') in (None, 'card'))
    card = d.get('scope') == 'card'
    rows = delete_targets(key, hashes, card)
    public = {}
    if key.startswith(('ln-movie-', 'ln-tv-')):
        for task in rows:
            try:
                public[task['hash']] = public_btih(task)
            except (Issue, ValueError, OSError, http.client.HTTPException):
                # Unknown privacy or BTIH means history only. Never persist the magnet.
                pass
    now = time.monotonic()
    for k in list(reviews):
        if reviews[k][0] <= now:
            del reviews[k]
    if len(reviews) >= 64:
        reviews.pop(next(iter(reviews)))
    token = secrets.token_urlsafe(24)
    reviews[token]=(now+120,key,list(hashes),card,tuple(map(signature,rows)),public)
    if card:
        tasks = [dict(hash=t['hash'], name=t['name'], first=t['manifest'][0]['name'], pick=PICK in flags(t),
                      count=len(t['manifest']),
                      size=downloaded_size(t)) for t in rows]
        return dict(token=token, scope='card', key=key, count=len(tasks), tasks=tasks,
                    fileCount=sum(t['count'] for t in tasks), size=sum(t['size'] for t in tasks))
    task=rows[0]
    return dict(token=token,count=1,name=task['name'],hash=task['hash'],key=key,
                season=season_number(task['hash']),files=task['manifest'],
                size=downloaded_size(task))


def confirmed_delete(d):
    token=d.get('token')
    check(d.get('confirm') is True and isinstance(token,str) and token in reviews, 'Сначала подтвердите удаление')
    expires,key,hashes,card,expected,public = reviews.pop(token)
    check(time.monotonic() < expires, 'Подтверждение устарело. Откройте меню заново.')
    rows = delete_targets(key, hashes, card)
    check(expected==tuple(map(signature,rows)), 'Список файлов изменился. Ничего не удалено.')
    archives.remember(DB, key, rows, public)
    q('delete',dict(hashes='|'.join(hashes),deleteFiles='true'))
    for h in hashes:
        forget_start(h)
        counts_cache.pop(h,None)
        totals_cache.pop(h,None)
    for _ in range(15):
        if not any(t['hash'] in hashes for t in q('info?category=lampa' if card else 'info?hashes='+hashes[0])):
            return dict(ok=True)
        time.sleep(.15)
    raise Issue('Удаление ещё не подтверждено qBittorrent. Обновите список.')

# A mutation may partly succeed even when its HTTP response is lost.
# Increment under LOCK before the first write to invalidate in-flight reads.
CATALOG_WRITES = {'source','cancel','add','choose','resume','discard','delete','season','unlink','prefer'}
catalog_revision = 0


def list_catalog(d):
    scope = d.get('scope')
    check(scope is None or isinstance(scope, str))
    for _ in range(3):
        with LOCK:
            revision = catalog_revision
            try:
                inventory = q('info?category=lampa&sort=added_on&reverse=true')
                check(isinstance(inventory, list), 'Не удалось прочитать список qBittorrent')
            except Unavailable:
                if scope == '':
                    raise
                return offline_archive(scope)
            torrents = [t for t in inventory if owned(t) and visible(t)]
            live = {t['hash'] for t in torrents}
            for cache in (counts_cache,totals_cache,privacy_retry):
                for h in cache.keys() - live:
                    cache.pop(h,None)
            for h in pending_starts.keys() - live:
                forget_start(h)
        # One SQLite snapshot per list. Never hold the qBittorrent lock here.
        sources = archives.sources(DB, scope=scope)
        saved = {h for h in sources.keys() - live if not sources[h].get('damaged') and sources[h]['hidden'] != '*'}
        if scope is None and not PREVIEW:
            missing = {h for h in saved if not sources[h]['archivedAt']} - {t['hash'] for t in inventory}
            if missing:
                with LOCK:
                    if revision != catalog_revision:
                        continue
                    # A category or owner change is not a deletion.
                    absent = set()
                    batch = sorted(missing)
                    for i in range(0,len(batch),75):
                        group = batch[i:i+75]
                        current = q('info?hashes=' + '|'.join(group))
                        absent.update(set(group) - {t['hash'] for t in current})
                    archives.mark_removed(DB, absent)
                    for h in absent:
                        sources[h] = archives.find(DB,h)
        metadata = library_metadata(live | saved) if scope is None else None
        rows = []
        for t in torrents:
            # Yield to stream authorization and position saves between tasks.
            with LOCK:
                if revision != catalog_revision:
                    break
                if scope is None:
                    rows.append(with_counts(t,metadata,sources.get(t['hash'])))
                else:
                    rows.append(dict(snapshot(t), **selection_totals(t)))
        else:
            pending = pending_bytes(rows)
            if scope is not None:
                rows = [row for row in rows if (row['key'] or 'hash-'+row['hash']) == scope]
                metadata = library_metadata({row['hash'] for row in rows} | saved, summary=True)
                for row in rows:
                    row.update(card_metadata(row, metadata))
                    src = sources.get(row['hash'])
                    if src and not src.get('damaged'):
                        row['sourceRev'] = src['sourceRev']
            historical = [archives.row(src, card_metadata(src, metadata), enabled=not PREVIEW, online=online_enabled())
                          for h, src in sources.items() if h in saved]
            result = dict(items=rows, archives=historical, free=disk_free(), pendingBytes=pending, instance=INSTANCE)
            if scope == '':
                result['existing'] = d.get('hash') in live
            with LOCK:
                if revision == catalog_revision:
                    return result
    raise Unavailable('Список загрузок изменился. Обновите его ещё раз.')


def offline_archive(scope):
    # No local playback links, deletion inferences or queue mutations on failure.
    saved = {h:s for h,s in archives.sources(DB, scope=scope).items()
             if not s.get('damaged') and s['hidden'] != '*'}
    metadata = library_metadata(saved, summary=scope is not None)
    rows = [dict(archives.row(s, card_metadata(s, metadata), enabled=not PREVIEW, online=online_enabled()),qbtOffline=True)
            for s in saved.values()]
    return dict(items=[], archives=rows, qbtOffline=True, free=None, pendingBytes=0, instance=INSTANCE)

PREVIEW_ROUTES={'list','files','progress','playback','season','zidoo','status'}


def service_status():
    return dict(version=VERSION, preview=PREVIEW, zidoo=ZIDOO_STATE, catalog='qBittorrent')


def archived_request(source, route, d):
    h = source['hash']
    # Allow only an already issued playback grant to finish saving its position.
    finishing = route == 'progress' and isinstance(d.get('report'),dict) and 'online' in d['report']
    check(finishing or source['hidden'] != '*', 'Раздача больше не привязана к карточке.')
    if route == 'files':
        return dict(archives.row(source, card_metadata(source), enabled=not PREVIEW,
                                 online=online_enabled(), details=True), instance=INSTANCE)
    i = d.get('id')
    check(type(i) is int)
    videos = source['videos'] if finishing else archives.linked(source)
    file = next((f for f in videos if f['id'] == i), None)
    check(file, 'Нет такого файла в сохранённой раздаче.')
    item = dict(index=i, name=file['name'], size=file['size'])
    if route == 'online':
        return online(source, d, archived_file=item)
    check(route == 'progress')
    return progress(source, d, archived_file=item)


def dispatch(route, d):
    global catalog_revision
    check(not PREVIEW or route in PREVIEW_ROUTES,'Изменения загрузок отключены')
    if route in CATALOG_WRITES:
        catalog_revision += 1
    if route=='source':
        return remember_native(d)
    if route=='status':
        return dict(service_status(), interval=INTERVAL)
    if route == 'parser':
        reason=d.get('reason')
        check(isinstance(reason,str) and re.fullmatch('missing|network|timeout|http[1-5][0-9]{2}|size|html|empty|format',reason))
        print('NAS parser','nnm' if d.get('nnm') is True else 'other',
              'pick' if d.get('pick') is True else 'all',reason,flush=True)
        return dict(ok=True)
    if route == 'playback':
        return playback_event(d)
    if route == 'review':
        return review_delete(d)
    if route == 'delete':
        return confirmed_delete(d)
    if route == 'list':
        result = list_catalog(d)
        if d.get('seasonMarks') is True and not PREVIEW:
            result['seasonMarks'] = store.season_marks(DB, d.get('scope'))
        return result
    if route == 'season-marks':
        check(d.get('instance') == INSTANCE, 'Сервис перезапущен. Обновите список серий.')
        return dict(instance=INSTANCE, seasonMarks=[store.change_season_marks(DB, d)])
    if route == 'add':
        return add(d)
    h = d.get('hash')
    offline = False
    try:
        t = get(h)
    except Unavailable:
        if route not in ('files','online','progress','prefer') or d.get('selection'):
            raise
        offline = True
        t = None
    if route == 'prefer':
        return prefer_source(t, d)
    if route == 'unlink':
        check(not t, 'Раздача уже добавлена в qBittorrent. Список изменился.')
        return archives.unlink(DB, archives.find(DB,h), d)
    if route in ('files', 'online', 'progress') and not d.get('selection') and (not t or not visible(t)):
        saved = archives.find(DB, h)
        if saved:
            if offline:
                if route == 'progress' and not (isinstance(d.get('report'),dict) and 'online' in d['report']):
                    raise Unavailable('qBittorrent временно недоступен')
                return dict(archived_request(saved, route, d), qbtOffline=True)
            if not t and not saved['archivedAt'] and not PREVIEW:
                archives.mark_removed(DB, [h])
                saved = archives.find(DB,h)
            return archived_request(saved, route, d)
        if offline:
            raise Unavailable('qBittorrent временно недоступен')
    check(t, 'Загрузка больше не найдена')
    if mixed_selection(t) or orphan_picker(t):
        if route=='resume' and d.get('retryPicker') is True and orphan_picker(t):
            check(d.get('key')==card_key(t) and d.get('addedOn')==(t.get('added_on') or 0), CHANGED)
            return begin_selection(t,True)
        check(route=='files' and not d.get('selection'), DRAFT_WARNING)
        return dict(snapshot(t), instance=INSTANCE, files=[], history={}, historyRev=0)
    if route == 'resume':
        check(not d.get('retryPicker'), CHANGED)
        identity = task_id(t)
        if 'key' in d or 'addedOn' in d:
            check(d.get('key')==identity[2] and d.get('addedOn')==(identity[1] or 0), CHANGED)
        if d.get('retryStart') is True:
            check(snapshot(t).get('startPending'), 'Состояние раздачи изменилось')
            _, digest, wanted = pending_starts[h]
            _, fs = confirmed_files(identity,digest,wanted)
            check_space(t,bytes_needed(fs,wanted))
            current, _ = confirmed_files(identity,digest,wanted)
            check(snapshot(current).get('startPending'), 'Состояние раздачи изменилось')
            counts_cache.pop(h,None)
            return start_selected(current,digest,wanted)
        if d.get('retrySelection') is True:
            check(PICK not in flags(t) and t['state'] in SEEDING, 'Состояние раздачи изменилось')
            fs = checked_files(t)
            check(selection_totals(t,fs).get('selectionStuck'), 'Нет ожидающих файлов')
            counts_cache.pop(h,None)
            return verify_download(identity,composition(fs),selected_ids(fs),True)
        check(t['state']=='error' and PICK not in flags(t),
              'Состояние изменилось. Возобновить можно только раздачу с ошибкой.')
        fs = checked_files(t)
        digest, wanted = composition(fs), selected_ids(fs)
        check(fs and wanted, 'Откройте выбор заново из торрентов')
        check_space(t,max(1,bytes_needed(fs,wanted)))
        current,_ = confirmed_files(identity,digest,wanted)
        check(current['state']=='error', CHANGED)
        q('start', dict(hashes=h))
        counts_cache.pop(h, None)
        return dict(ok=True)
    if route == 'season':
        n = d.get('season')
        check(snapshot(t)['key'].startswith('ln-tv-') and PICK not in flags(t))
        check(type(n) is int and -1 <= n <= 999)
        checked_files(t)
        store.assign(DB, h, n)
        return dict(ok=True)
    if route == 'progress':
        return progress(t,d)
    if route == 'online':
        return online(t,d)
    if route == 'cancel':
        return cancel_metadata(h,t,d)
    if route == 'discard':
        return discard(h, t, d)
    if route == 'choose':
        return choose(t,d)
    check(route == 'files')
    data = dict(snapshot(t), instance=INSTANCE)
    # Live diagnostics belong only to the open release, never to the counts cache.
    eta = t.get('eta')
    if type(eta) is int and 0 < eta < 8640000:
        data['eta'] = eta
    availability = t.get('availability')
    if type(availability) in (float,int) and 0 <= availability < 1:
        data['incomplete'] = True
    if t.get('num_seeds') == 0 and t.get('num_leechs') == 0:
        data['noPeers'] = True
    if data['pick'] and d.get('selection'):
        check_selection(t,d)
        # A waiting picker needs only the live state, not the library database.
        if t['state'] not in ('stoppedDL','pausedDL'):
            return dict(data, files=[], historyRev=0)
    data.update(card_metadata(data))
    data['files'] = []
    source = None
    if t['state'] not in ('metaDL','forcedMetaDL','allocating','checkingResumeData') and (
            t['state'] != 'queuedDL' or (not data['pick'] and t['size'] > 0)):
        manifest = files(h)
        if data['pick']:
            data['fileCount'] = len(manifest)
            data['fullSize'] = sum(f['size'] for f in manifest)
            if manifest and d.get('selection'):
                entry = check_selection(t,d)
                digest = composition(manifest)
                check(entry['digest'] in (None,digest), CHANGED)
                entry['digest'] = digest
        else:
            data['opened'] = int(time.monotonic())
            data['choice'] = selection_proof(t,manifest,data['opened'])
            data.update(selection_totals(t,manifest))
            source = mirror_source(t,manifest,archives.find(DB,h))
        extras = {}
        if not data['pick'] and any(not f['priority'] and video(f) for f in manifest):
            extras = saved_extras(source, data['key'])
        for f in manifest:
            if video(f) or Path(f['name']).suffix.lower() in ('.srt','.ass','.ssa','.vtt','.sub','.idx','.mka','.ac3','.dts'):
                ready = playable(t, f)
                data['files'].append(dict(id=f['index'], name=f['name'], size=f['size'],
                    progress=f['progress'], priority=f['priority'], video=video(f),
                    online=online_candidate(t,f,data['key']) and (not source or source['restorable']),
                    url='/_nas/play/%s/%s/%s/%s' % (h, f['index'], ticket(h,f['index']),
                        quote(Path(f['name']).name)) if ready else ''))
                if not f['priority']:
                    data['files'][-1].update(extras.get((f['index'], f['name'], f['size']), {}))
    return archives.decorate(data,source)

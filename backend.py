"""Lampa Vault. Only fixed Docker services, no writes to the media tree."""
import http.client
import ipaddress
import sqlite3
from contextlib import closing
import base64, hashlib, hmac, http.cookiejar, json, os, re, secrets, shutil
import threading, time, urllib.error, urllib.request
from urllib.parse import parse_qsl, urlencode, urlsplit, quote
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = 'http://qbittorrent:8080'
ROOT = Path('/data/torrents/lampa')
DB = Path('/state/history-v2.sqlite3')
CAT = 'lampa'
TAG = 'lampa-vault-v1'
# Previously added torrents keep their ownership marker. Never retag existing tasks.
OWNER_TAGS = {TAG, 'lampa-nas-v1'}
CLIENT_HEADER = 'X-Lampa-Vault'
LEGACY_HEADER = 'X-Lampa-NAS'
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
WEB_HOST = os.getenv('NAS_HOST','localhost:9121')
LAMPA_ORIGIN = 'http://' + WEB_HOST
VERSION = Path(__file__).with_name('VERSION').read_text().strip()
PLUGIN_FILE = Path(__file__).with_name('plugin.js')

def binary_setting(name, default):
    value = os.getenv(name, default)
    if value not in ('0','1'):
        raise ValueError(name + (' (NAS_PREVIEW)' if name=='PREVIEW' else '') + ' must be exactly 0 or 1')
    return value == '1'

PREVIEW = binary_setting('PREVIEW','1')
REQUIRE_HISTORY = binary_setting('REQUIRE_HISTORY','0')
ORIGINS = {LAMPA_ORIGIN} | {s.strip() for s in os.getenv('EXTRA_ORIGINS','').split(',') if s.strip()}
for allowed in ORIGINS:
    if (not re.fullmatch(r'https?://[A-Za-z0-9.-]+(?::[0-9]{1,5})?',allowed)
            or not urlsplit(allowed).hostname or urlsplit(allowed).port == 0):
        raise ValueError('Invalid NAS_HOST or EXTRA_ORIGINS')
SYNC_ORIGIN = '' if PREVIEW else os.getenv('LAMPA_SYNC_ORIGIN','').strip()
if SYNC_ORIGIN and SYNC_ORIGIN not in ORIGINS:
    raise ValueError('LAMPA_SYNC_ORIGIN must be an allowed Lampa origin')

def torrserver_config(value):
    # This address is public in the plugin. Never include logins or query
    # strings, never make server-side requests, and keep NAS available on typos.
    value = value.strip()
    if not value:
        return 'lampa', ''
    if value.lower() == 'off':
        return 'off', ''
    if len(value) <= 512 and re.fullmatch(
            r'https?://[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:/[A-Za-z0-9_~.-]+)*/?', value):
        try:
            url = urlsplit(value)
            if (url.port != 0 and url.hostname and all(re.fullmatch(
                    r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label) for label in url.hostname.split('.'))
                    and not {'.', '..'}.intersection(url.path.split('/'))):
                return 'custom', value.rstrip('/')
        except ValueError:
            pass
    return 'invalid', ''

TORRSERVER_MODE, TORRSERVER_URL = torrserver_config(os.getenv('TORRSERVER_URL', ''))

def plugin():
    # Allow a read-only bind mount of plugin.js to be updated separately.
    config = dict(server=LAMPA_ORIGIN, origins=sorted(ORIGINS), preview=PREVIEW,
                  version=VERSION, zidoo=bool(ZIDOO_HOST and ZIDOO_SMB_ROOT), syncOrigin=SYNC_ORIGIN,
                  torrServerUrl=TORRSERVER_URL)
    js = PLUGIN_FILE.read_text()
    if js.count('/*NAS_V2_CONFIG*/null') != 1:
        raise ValueError('Incompatible plugin.js')
    return js.replace('/*NAS_V2_CONFIG*/null',json.dumps(config, separators=(',',':')))
HASH = re.compile('[0-9a-f]{40}')
PLAY_PATH = re.compile(r'/_nas/play/([0-9a-f]{40})/([0-9]{1,9})/([0-9a-f]{64})/[^/]+')
MEDIA = {'.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
         '.webm': 'video/webm', '.m4v': 'video/mp4', '.ts': 'video/mp2t',
         '.m2ts': 'video/mp2t', '.mov': 'video/quicktime', '.mpg': 'video/mpeg',
         '.mpeg': 'video/mpeg', '.wmv': 'video/x-ms-wmv'}
class Issue(Exception):
    status = 400

class Conflict(Issue):
    status = 409

class Unavailable(Issue):
    status = 503

def check(ok, msg='Некорректный запрос'):
    if not ok:
        raise Issue(msg)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

class Client:
    def __init__(self):
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}),
            NoRedirect(), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.auth = False
        self.retry = 0

    def request(self, route, fields=None, blob=None):
        if PREVIEW and route != 'auth/login':
            check(fields is None and blob is None, 'Изменения загрузок в бете отключены')
        headers = {'Referer': BASE + '/', 'Origin': BASE}
        body = None if fields is None else urlencode(fields).encode()
        if route == 'torrents/add':
            b = secrets.token_hex(24)
            headers['Content-Type'] = 'multipart/form-data; boundary=' + b
            prefix = ('--' + b + '\r\nContent-Disposition: form-data; name="').encode()
            body = b''.join(prefix + k.encode() + b'"\r\n\r\n' + str(v).encode() + b'\r\n'
                            for k, v in fields.items())
            if blob:
                body += prefix + b'torrents"; filename="item.torrent"\r\nContent-Type: application/x-bittorrent\r\n\r\n' + blob + b'\r\n'
            body += ('--' + b + '--\r\n').encode()
        req = urllib.request.Request(BASE + '/api/v2/' + route, body, headers)
        with self.http.open(req, timeout=9) as r:
            if route == 'auth/login':
                print('qBittorrent login HTTP', r.status)
                if r.status == 204:
                    return 'Ok.'
            return r.read().decode()

    def call(self, route, fields=None, blob=None):
        try:
            return self._call(route, fields, blob)
        except (OSError, http.client.HTTPException, UnicodeError, json.JSONDecodeError) as exc:
            raise Unavailable('qBittorrent временно недоступен. Повторите позже.') from exc

    def _call(self, route, fields, blob):
        login_error = 'Проверьте логин, пароль и разрешённые имена WebUI qBittorrent'
        if not self.auth:
            if not PASSWORD:
                raise Unavailable('Укажите QBT_PASSWORD в переменных стека Portainer')
            if time.monotonic() < self.retry:
                raise Unavailable(login_error if self.retry==float('inf') else
                                  'Сессия WebUI недоступна. Повторите через минуту.')
            self.retry = time.monotonic() + 60
            logged_in = False
            try:
                reply = self.request('auth/login', dict(username=USER, password=PASSWORD))
                if reply.strip() != 'Ok.':
                    self.retry = float('inf')
                    raise Unavailable(login_error)
                logged_in = True
                version = self.request('app/version').strip().lstrip('v')
            except urllib.error.HTTPError as ex:
                print('qBittorrent login failed HTTP', ex.code)
                if not logged_in and ex.code in (401,403):
                    self.retry = float('inf')
                    raise Unavailable(login_error)
                raise Unavailable('Не удалось подключиться к qBittorrent. Повторите позже.')
            check(version.split('.')[0] == '5',
                  'Эта версия плагина рассчитана на qBittorrent 5.x')
            self.auth = True
            print('qBittorrent', version if re.fullmatch('[0-9.]+',version) else '5.x', 'connected')
        try:
            result = self.request('torrents/' + route, fields, blob)
        except urllib.error.HTTPError as ex:
            if ex.code in (401, 403):
                self.auth = False
                raise Unavailable('Сессия WebUI истекла или доступ ограничен. Повторите через минуту.')
            error = Unavailable if ex.code >= 500 or ex.code in (408,429) else Issue
            raise error('qBittorrent · ' + route.split('?')[0] + ' · HTTP ' + str(ex.code))
        if fields is None:
            return json.loads(result)
        check(result.strip() != 'Fails.', 'qBittorrent отклонил раздачу')
        return result

qbt = Client()
q = qbt.call

def magnet(raw):
    check(isinstance(raw, str) and len(raw) <= 32768 and raw.lower().startswith('magnet:?'),
          'Нужна magnet-ссылка или файл .torrent')
    args = parse_qsl(urlsplit(raw).query, max_num_fields=256)
    ids = [v[9:].lower() for k,v in args if k == 'xt' and v.lower().startswith('urn:btih:')]
    check(len(ids) == 1, 'Нужна раздача с идентификатором BTIH (v1 или гибридная)')
    h = ids[0]
    if re.fullmatch('[a-z2-7]{32}', h):
        h = base64.b32decode(h.upper()).hex()
    check(HASH.fullmatch(h))
    keep = [('xt', 'urn:btih:' + h)]
    for k,v in args:
        if k in ('dn','tr') and len(v) < 2048 and not re.search(r'[\x00-\x1f]', v):
            if k == 'dn' or urlsplit(v).scheme in ('https','http','udp'):
                keep.append((k,v))
    return h, 'magnet:?' + urlencode(keep, safe=':', quote_via=quote)

def torrent_id(buf):
    # Hash the original bencoded info dictionary, without normalizing its bytes.
    def read(i, depth):
        check(depth < 48 and i < len(buf))
        t = buf[i:i+1]
        if t in (b'l', b'd'):
            i += 1
            while buf[i:i+1] != b'e':
                _, i = read(i, depth+1)
                if t == b'd':
                    _, i = read(i, depth+1)
            return None, i+1
        if t == b'i':
            return None, buf.index(b'e', i+1)+1
        p = buf.index(b':', i, i+12)
        check(buf[i:p].isdigit())
        end = p+1+int(buf[i:p])
        check(end <= len(buf))
        return buf[p+1:end], end
    check(buf[:1] == b'd', 'Парсер вернул не .torrent')
    i, info = 1, None
    while buf[i:i+1] != b'e':
        key, start = read(i, 1)
        _, i = read(start, 1)
        if key == b'info':
            check(info is None and buf[start:start+1] == b'd')
            info = buf[start:i]
    check(i+1 == len(buf) and info and b'6:pieces' in info, 'Нужен .torrent v1 или гибридный')
    return hashlib.sha1(info).hexdigest()

def nnm_metadata(topic):
    # The browser cannot follow a redirect to a non-HTTP URI. Read the
    # Location once, never request it. Client input is only a topic number.
    check(isinstance(topic,str) and re.fullmatch('[1-9][0-9]{0,11}',topic),
          'Некорректный номер раздачи NNM-Club')
    c = http.client.HTTPConnection('lampac',9118,timeout=18)
    try:
        c.request('GET','/nnmclub/parsemagnet?id='+topic)
        with c.getresponse() as r:
            code = r.status
            print('NAS nnm HTTP',code,flush=True)
            if code in (301,302,303,307,308):
                value = r.getheader('Location','')
                check(value.lower().startswith('magnet:?'), 'Lampac перенаправил запрос на веб-страницу')
            else:
                check(code==200, 'Не удалось получить список файлов от Lampac (HTTP '+str(code)+')')
                raw = r.read(8388609)
                check(0<len(raw)<=8388608, 'Пустой или слишком большой ответ Lampac')
                check(raw.strip() not in (b'disable',b'disabled'), 'NNM-Club отключён в Lampac')
                if raw.startswith(b'd'):
                    torrent_id(raw)
                    return dict(blob=base64.b64encode(raw).decode())
                check(len(raw)<=32768, 'Lampac не вернул .torrent')
                value = raw.decode().strip()
                check(value.lower().startswith('magnet:?'), 'Lampac не получил ссылку от NNM-Club')
            _, uri = magnet(value.replace('&amp;','&'))
            return dict(uri=uri)
    except TimeoutError:
        raise Issue('Lampac не ответил за 18 секунд')
    except (OSError,http.client.HTTPException):
        raise Issue('Сбой соединения с локальным Lampac')
    except (ValueError,IndexError):
        raise Issue('Не удалось прочитать ответ Lampac')
    finally:
        c.close()

def resolve_nnm(data, probe):
    try:
        fields = nnm_metadata(data.get('topic'))
    except Issue as e:
        print('NAS nnm failed',str(e),flush=True)
        raise
    kind = 'magnet' if 'uri' in fields else '.torrent'
    print('NAS nnm', 'check' if probe else 'pick' if data.get('pick') is True else 'all',kind,flush=True)
    if probe:
        return dict(kind=kind)
    return dict(fields,key=data.get('key',''),pick=data.get('pick') is True)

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

# The initial test film was added manually, before cards were available.
KNOWN_CARDS = json.loads(os.getenv('NAS_CARDS') or '{}')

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

def mixed_selection(t):
    # Older clients could start a transfer before removing the draft tag.
    return PICK in flags(t) and (t['progress']>0 or t.get('completed',0)>0 or
            t['state'] in SEEDING | {'downloading','forcedDL','stalledDL','stoppedUP','pausedUP'} or
            (t['state']=='queuedDL' and t['size']>0))

def visible(t):
    return PICK not in flags(t) or mixed_selection(t)

def snapshot(t):
    tags = flags(t)
    row = dict(failure=failure(t), hash=t['hash'], name=t['name'], state=t['state'], progress=t['progress'],
                size=t['size'], left=remaining(t), speed=t['dlspeed'], pick=PICK in tags,
                key=next((x for x in tags if re.fullmatch('ln-(movie|tv)-[0-9]+', x)), KNOWN_CARDS.get(t['hash'],'')))

    if mixed_selection(t):
        row.update(pick=False, failure='draft', recoveryRequired=True)
    pending = pending_starts.get(t['hash'])
    if pending:
        if PICK not in tags and t['state'] in STOPPED and pending[0]==t.get('added_on'):
            row['startPending'] = True
        elif pending[0]!=t.get('added_on') or not t['state'].startswith('checking'):
            pending_starts.pop(t['hash'],None)
    return row

# The picker needs qBittorrent metadata, but the task is not a library entry
# until the selection is confirmed. Bind cancellation to this opening only.
selections = {}

def begin_selection(t, existing):
    h = t['hash']
    token = secrets.token_urlsafe(18)
    selections[h] = (token, t.get('added_on'), time.monotonic()+7200)
    return dict(hash=h, existing=existing, pick=True, selection=token)

def check_selection(t, d):
    current = selections.get(t['hash'])
    check(current and current[0]==d.get('selection') and current[1]==t.get('added_on')
          and PICK in flags(t), 'Выбор уже закрыт или открыт на другом устройстве')

def add(d):
    blob = None
    args = {}
    if d.get('blob'):
        blob = base64.b64decode(d['blob'], validate=True)
        h = torrent_id(blob)
    else:
        h, args['urls'] = magnet(d.get('uri'))
    t = get(h)
    if t:
        if PICK in flags(t):
            check(not mixed_selection(t), DRAFT_WARNING)
            check(not d.get('key') or snapshot(t)['key']==d['key'], 'Раздача открыта в другой карточке')
            return begin_selection(t, True)
        return dict(hash=h, existing=True, pick=False)
    pick = d.get('pick') is True
    if CAT not in q('categories'):
        q('createCategory', dict(category=CAT, savePath=str(ROOT)))
    tags = [TAG]
    if pick:
        tags.append(PICK)
    if re.fullmatch('ln-(movie|tv)-[0-9]{1,14}', d.get('key','')):
        tags.append(d['key'])
    args.update(category=CAT, tags=','.join(tags), autoTMM='false', savepath=str(ROOT / h),
                useDownloadPath='false', stopped='true' if pick and blob else 'false',
                stopCondition='MetadataReceived' if pick and not blob else 'None')
    q('add', args, blob)
    for _ in range(12):
        t = get(h)
        if t:
            if pick and PICK in flags(t):
                return begin_selection(t, False)
            return dict(hash=h, existing=False, pick=False)
        time.sleep(.15)
    raise Issue('Добавление пока не подтверждено. Проверьте раздел «Скачанные».')

def files(h):
    return q('files?hash=' + h)

def bytes_needed(manifest, wanted):
    return sum(max(1,round(f['size']*(1-f['progress']))) for f in manifest
               if f['index'] in wanted and f['size']>0 and f['progress']<1)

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
        raise Issue('Недостаточно места для выбранных файлов. Освободите ещё ' + amount + ' на NAS.')

def verify_download(h, original, wanted, recover):
    # qBittorrent publishes priorities before switching from upload to download.
    # Only an explicit choice/retry can wake a stale seed, never a library poll.
    for attempt in range(2):
        for n in range(5):
            t = get(h)
            check(t and t.get('added_on')==original.get('added_on'),
                  'Раздача изменилась. Откройте список заново.')
            check(PICK not in flags(t), DRAFT_WARNING)
            if t['state'] not in SEEDING and not t['state'].startswith(('stopped','paused')):
                break
            if n<4:
                time.sleep(.2)
        fs = files(h)
        check({f['index'] for f in fs if f['priority']>0}==wanted,
              'Выбор файлов изменился. Откройте список заново.')
        result = dict(snapshot(t), **selection_totals(t,fs))
        if (attempt or not recover or not result.get('selectionStuck') or
                t.get('force_start') or t['state']=='forcedUP' or t['dlspeed']>0):
            break
        check_space(t,result['left'])
        # Recheck ownership, queue state and selection just before stopping.
        current = get(h)
        check(current and current.get('added_on')==t.get('added_on') and PICK not in flags(current))
        latest = files(h)
        check({f['index'] for f in latest if f['priority']>0}==wanted,
              'Выбор файлов изменился. Откройте список заново.')
        if (current['state']!=t['state'] or current.get('force_start') or current['dlspeed']>0
                or not selection_totals(current,latest).get('selectionStuck')):
            continue
        q('stop',dict(hashes=h))
        for n in range(8):
            current = get(h)
            check(current and current.get('added_on')==t.get('added_on') and PICK not in flags(current),
                  'Раздача изменилась. Проверьте её в qBittorrent.')
            if current['state'].startswith(('stopped','paused')):
                check({f['index'] for f in files(h) if f['priority']>0}==wanted,
                      'Выбор изменился. Раздача остановлена, проверьте её в qBittorrent.')
                q('start',dict(hashes=h))
                break
            if current['state'] not in SEEDING:
                break
            time.sleep(.15)
    return dict(ok=True, **{k:result[k] for k in ('state','progress','left','speed','selectionStuck','failure') if k in result})

def start_selected(t, wanted):
    # Removal of the draft tag is irreversible from the picker's perspective.
    # A timeout here may mean qBittorrent already started. Never auto-retry.
    h = t['hash']
    try:
        q('start', dict(hashes=h))
    except (Issue, OSError, http.client.HTTPException):
        return dict(ok=True, state=t['state'], startPending=True)
    try:
        result = verify_download(h,t,wanted,False)
    except (Unavailable, OSError, http.client.HTTPException):
        return dict(ok=True, state=t['state'], startPending=True)
    if result['state'] in STOPPED:
        result['startPending'] = True
    elif not result['state'].startswith('checking'):
        pending_starts.pop(h,None)
    return result

def selected(h, t, ids):
    initial = PICK in flags(t)
    if initial:
        check(t['state'] in ('stoppedDL','pausedDL'),
              'Дождитесь получения списка файлов и остановки раздачи')
    else:
        check(t['state'] not in ('error','missingFiles','moving'), 'Проверьте состояние раздачи')
    fs = files(h)
    check(isinstance(ids, list) and ids and all(type(i) is int for i in ids))
    wanted = set(ids)
    all_ids = {f['index'] for f in fs}
    check(wanted <= all_ids and any(f['index'] in wanted and video(f) for f in fs),
          'Выберите хотя бы один видеофайл')
    active = {f['index'] for f in fs if f['priority'] > 0}
    groups = [(wanted, 1), (all_ids - wanted, 0)] if initial else [(wanted - active, 1)]
    if not initial:
        wanted |= active
    if initial or wanted!=active or t['state'] in STOPPED:
        check_space(t,bytes_needed(fs,wanted))
    for group, pr in groups:
        group = sorted(group)
        for i in range(0, len(group), 200):
            q('filePrio', dict(hash=h, id='|'.join(map(str,group[i:i+200])), priority=pr))
    for _ in range(10):
        if {f['index'] for f in files(h) if f['priority'] > 0} == wanted:
            break
        time.sleep(.15)
    else:
        raise Issue('Выбор не подтверждён клиентом. Проверьте список файлов.')
    original = t
    t = get(h)
    check(t and t.get('added_on')==original.get('added_on'), 'Раздача изменилась')
    if not initial:
        check(PICK not in flags(t))
        if wanted!=active and t['state'] in STOPPED and original['state'] in STOPPED:
            q('start', dict(hashes=h))
        return verify_download(h,original,wanted,wanted!=active)
    check(PICK in flags(t) and t['state'] in STOPPED and not mixed_selection(t), DRAFT_WARNING)
    # Record the exact selection before sending the request. If the reply is
    # lost, a later read can offer a retry only for the same untagged pause.
    pending_starts[h] = (t.get('added_on'), frozenset(wanted))
    try:
        q('removeTags', dict(hashes=h, tags=PICK))
    except (Unavailable, OSError, http.client.HTTPException):
        current = get(h)
        if not current or PICK in flags(current):
            raise
    for _ in range(10):
        current = get(h)
        check(current and current.get('added_on')==original.get('added_on'), DRAFT_WARNING)
        if PICK not in flags(current):
            break
        check(current['state'] in STOPPED, DRAFT_WARNING)
        time.sleep(.15)
    else:
        raise Issue('Метка выбора ещё не снята. Проверьте раздачу в qBittorrent.')
    check(current['state'] in STOPPED, DRAFT_WARNING)
    check({f['index'] for f in files(h) if f['priority']>0}==wanted, DRAFT_WARNING)
    return start_selected(current,wanted)

def video(f):
    return Path(f['name']).suffix.lower() in MEDIA

def ticket(h, i):
    return hmac.digest(KEY, (h + '/' + str(i)).encode(), 'sha256').hex()

def stream(h, i, sig):
    check(hmac.compare_digest(sig, ticket(h,i)))
    t = get(h)
    check(t and PICK not in flags(t) and t['state'] not in ('error','missingFiles','moving'))
    f = next((f for f in files(h) if f['index']==i), None)
    check(f and video(f) and f['progress']==1 and f['priority'] > 0)
    rel = media_path(h, f)
    return '/_nas_file/' + h + '/' + quote(str(rel)), MEDIA[rel.suffix.lower()]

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

def online_candidate(t, f, key):
    return (not PREVIEW and TORRSERVER_MODE in ('lampa','custom')
            and key.startswith('ln-tv-') and PICK not in flags(t)
            and t['state'] in ('downloading', 'forcedDL', 'stalledDL', 'queuedDL')
            and video(f) and f['priority'] > 0 and f['size'] > 0 and 0 <= f['progress'] < 1)

def online_ticket(h, f, session):
    # This proof only authorizes timeline reports. It cannot open /play or SMB.
    payload = json.dumps(['online', h, f['index'], f['name'], f['size'], session])
    return hmac.digest(KEY, payload.encode(), 'sha256').hex()

def online(t, d):
    h, i = t['hash'], d.get('id')
    playback_tag(d)
    key = snapshot(t)['key']
    check(type(i) is int and i >= 0 and key == d.get('key') and key.startswith('ln-tv-'))
    f = next((f for f in files(h) if f['index'] == i), None)
    check(f and f['name'] == d.get('name') and f['size'] == d.get('size'),
          'Список файлов изменился. Откройте серию заново.')
    if playable(t, f):
        return dict(ready=True)
    check(online_candidate(t, f, key), 'Состояние загрузки изменилось. Проверьте серию.')
    props = q('properties?hash=' + h)
    check(props.get('private', props.get('is_private')) is False,
          'Для этой раздачи просмотр через TorrServer недоступен. Дождитесь загрузки.')
    # Never forward WebUI links, trackers with passkeys or web seeds to Lampa.
    # For hybrids use the actual v1 info hash. A truncated v2 hash is not a BTIH.
    v1 = t.get('infohash_v1')
    if v1 is None:
        v1, _ = magnet(t.get('magnet_uri'))
    check(v1.lower() == h, 'TorrServer нужен торрент с хешем v1.')
    return dict(link='magnet:?xt=urn:btih:' + h, proof=online_ticket(h, f, d['session']),
                history=history(h))

def init_history():
    DB.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        db.execute("""CREATE TABLE IF NOT EXISTS progress(
            rev INTEGER PRIMARY KEY AUTOINCREMENT, torrent TEXT NOT NULL, file INTEGER NOT NULL,
            seconds INTEGER NOT NULL, duration INTEGER NOT NULL, percent INTEGER NOT NULL,
            UNIQUE(torrent,file))""")

        # A manual edit invalidates all older sessions, even after later playback.
        # Keep the beta.1 progress table intact for rollback.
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
        if SYNC_ORIGIN:
            db.execute("""CREATE TABLE IF NOT EXISTS home_sync(
                rev INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL UNIQUE,
                changed INTEGER NOT NULL, payload TEXT)""")

# One local Lampa profile. This table never addresses qBittorrent files or
# modifies their playback history. A NULL payload remembers a removed bookmark.
HOME_KEY = re.compile(r'(time|history|like|book|wath|mark):([1-9][0-9]{0,13})')
HOME_MARKS = ('look','viewed','scheduled','continued','thrown')
HOME_BATCH = 100

def home_payload(kind, item_id, value, changed):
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
        if kind=='mark':
            check(value.get('mark') in HOME_MARKS)
            clean['mark'] = value['mark']
        for field in ('title','original_title','name','original_name','original_language','overview'):
            text = value.get(field)
            if isinstance(text,str) and text:
                clean[field] = re.sub(r'[<>\x00-\x1f]', ' ', text[:1200 if field=='overview' else 240])
        check(clean.get('title') or clean.get('name'))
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

def home_sync(d):
    since, changes, seed = d.get('since'), d.get('changes'), d.get('seed',False)
    check(type(since) is int and 0<=since<2**53 and type(seed) is bool)
    check(isinstance(changes,list) and len(changes)<=HOME_BATCH)
    now = time.time_ns()//1000000
    batch = []
    for event in changes:
        check(isinstance(event,dict) and isinstance(event.get('key'),str) and 'value' in event)
        key, stamp = event['key'], event.get('at')
        match = HOME_KEY.fullmatch(key)
        check(match and type(stamp) is int and 0<=stamp<2**53)
        check(not seed or event['value'] is not None)
        # A first import has no bookmark timestamps. Never infer a removal
        # from a missing item or resurrect a previously deleted bookmark.
        if seed and match[1]!='time':
            stamp = 0
        stamp = min(stamp,now)
        batch.append((key,stamp,home_payload(match[1], match[2], event['value'], stamp)))
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute('BEGIN IMMEDIATE' if batch else 'BEGIN')
        top = db.execute('SELECT COALESCE(MAX(rev),0) FROM home_sync').fetchone()[0]
        if since>top:
            return dict(reset=True)
        corrections = []
        for key, stamp, payload in batch:
            old = db.execute('SELECT rev,changed,payload FROM home_sync WHERE item=?',(key,)).fetchone()
            if old and stamp<=old[1]:
                # The client may have skipped this revision while a local edit was queued.
                if not seed and old[0]<=since and payload!=old[2]:
                    corrections.append([key,json.loads(old[2]) if old[2] else None])
                continue
            db.execute('INSERT OR REPLACE INTO home_sync(item,changed,payload) VALUES(?,?,?)',
                       (key,stamp,payload))
        if seed:
            return dict(now=now)
        rows = db.execute('SELECT rev,item,payload FROM home_sync WHERE rev>? ORDER BY rev LIMIT ?',
                          (since,HOME_BATCH+1)).fetchall()
    more = len(rows)>HOME_BATCH
    rows = rows[:HOME_BATCH]
    items = [[key,json.loads(data) if data else None] for _,key,data in rows]
    return dict(now=now,since=rows[-1][0] if rows else since,more=more,items=corrections+items)

def season_number(h):
    if DB.is_file():
        with closing(sqlite3.connect(DB)) as db:
            row = db.execute('SELECT number FROM seasons WHERE torrent=?',(h,)).fetchone()
            if row:
                return row[0]

def history(h):
    if not DB.is_file():
        return {}
    with closing(sqlite3.connect(DB)) as db:
        return {str(i):dict(rev=r,time=s,duration=d,percent=p) for i,r,s,d,p in db.execute(
            'SELECT file,rev,seconds,duration,percent FROM progress WHERE torrent=?',(h,))}

def library_metadata(hashes, summary=False):
    """Read seasons and positions together. Release SQLite before querying qBittorrent."""
    data = {h: dict(historyRev=0) if summary else dict(historyRev=0, history={}, season=None) for h in hashes}
    if not data or not DB.is_file():
        return data
    keys = list(data)
    with closing(sqlite3.connect(DB)) as db:
        db.execute('BEGIN')
        for offset in range(0, len(keys), 400):
            batch = keys[offset:offset+400]
            where = ' WHERE torrent IN (' + ','.join('?' for _ in batch) + ')'
            if summary:
                for h, rev in db.execute('SELECT torrent,MAX(rev) FROM progress' + where + ' GROUP BY torrent', batch):
                    data[h]['historyRev'] = rev
                continue
            for h, n in db.execute('SELECT torrent,number FROM seasons' + where, batch):
                data[h]['season'] = n
            for h, i, r, s, d, p in db.execute(
                    'SELECT torrent,file,rev,seconds,duration,percent FROM progress' + where, batch):
                data[h]['historyRev'] = max(data[h]['historyRev'], r)
                data[h]['history'][str(i)] = dict(rev=r, time=s, duration=d, percent=p)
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

def manual_revision(db, h, i):
    row = db.execute('SELECT rev FROM manual_changes WHERE torrent=? AND file=?',(h,i)).fetchone()
    return row[0] if row else 0

def progress(t, d, *, zidoo=False, expected_name=None):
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
    f = next((f for f in files(h) if f['index']==i),None)
    if expected_name is not None:
        check(f and f['name']==expected_name)
    if report is not None and 'online' in report:
        proof = report['online']
        check(not PREVIEW and f and video(f) and f['priority'] > 0
              and isinstance(proof, str) and re.fullmatch('[a-f0-9]{64}', proof)
              and hmac.compare_digest(proof, online_ticket(h, f, report['session'])),
              'Сеанс TorrServer больше недоступен')
        tag += ' via=torrserver'
    else:
        check(f and playable(t,f), 'Файл недоступен')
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
    # Android reports the final time on return. Another player's newer
    # checkpoint must not discard this exit, even if the viewer rewound.
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        old = db.execute('SELECT rev FROM progress WHERE torrent=? AND file=?',(h,i)).fetchone()
        current = old[0] if old else 0
        # A replay after a disconnect might predate another player's exit or
        # repeat a committed request whose response was lost.
        if current!=rev and not (report is not None and not report.get('retry') and manual_revision(db,h,i)<=rev<current):
            raise Conflict('Прогресс изменился на другом устройстве. Откройте список заново.')
        new = db.execute('INSERT OR REPLACE INTO progress(torrent,file,seconds,duration,percent) VALUES(?,?,?,?,?)',
                         (h,i,s,length,pct)).lastrowid
        if not zidoo and report is None:
            db.execute('INSERT OR REPLACE INTO manual_changes VALUES(?,?,?)',(h,i,new))
    print('NAS progress',d['action'],'file',i,'time',s,'duration',length,'percent',pct,tag,flush=True)
    return dict(rev=new,time=s,duration=length,percent=pct)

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

def zidoo_request(host, route):
    conn = http.client.HTTPConnection(host, 9529, timeout=2)
    try:
        conn.request('GET', route)
        reply = conn.getresponse()
        check(reply.status == 200)
        body = reply.read(65537)
        check(len(body) <= 65536)
        data = json.loads(body)
        check(isinstance(data, dict) and data.get('status') in (200, 806))
        return data
    finally:
        conn.close()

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
            matches = [f for f in files(h) if f['name'] == name]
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
                f = t and next((v for v in files(h) if v['index']==i),None)
                check(f and playable(t,f), 'Файл недоступен')
                path = ZIDOO_SMB_ROOT + '/' + h + '/' + str(media_path(h,f))
                ZIDOO_OPENING_HASH = h
            try:
                route = '/ZidooFileControl/openFile?path=' + quote(path,safe='') + '&videoplaymode=0'
                check(zidoo_request(ZIDOO_HOST,route)['status']==200, 'Zidoo не открыла файл по SMB')
                # The previous episode may remain visible for several polls.
                for _ in range(10):
                    time.sleep(0.7)
                    try:
                        data = zidoo_status(ZIDOO_HOST)
                    except (OSError, http.client.HTTPException):
                        continue
                    v = data.get('video') or {}
                    if (data['status']==200 and v.get('path')==path and v.get('status')==1
                            and (v.get('duration') or 0)>0):
                        break
                else:
                    raise Issue('Запуск не подтверждён. Проверьте папку SMB на Zidoo')
                if ACTIVE_TRACKER:
                    ACTIVE_TRACKER.finish()
                with LOCK:
                    saved = history(h).get(str(i), {})
                if ACTIVE_TRACKER:
                    ACTIVE_TRACKER.begin((h,i), path, saved)
                ZIDOO_WAKE.set()
                restart = d.get('restart') is True
                pos = 0 if restart or saved.get('percent',0)>=90 else saved.get('time',0)*1000
                if ((saved or restart) and 0<=pos<v['duration']
                        and abs(v.get('currentPosition',0)-pos)>3000):
                    # The spelling "positon" is required by the Zidoo API.
                    route = '/ZidooVideoPlay/seekTo?positon=' + str(pos)
                    check(zidoo_request(ZIDOO_HOST,route)['status']==200, 'Zidoo не приняла перемотку')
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

class ZidooTracker:
    """One SMB/HTTP player. All live access is serialized by ZIDOO_CONTROL."""
    def __init__(self):
        self.clear()

    def clear(self):
        self.smb = self.key = self.last = self.name = None
        self.paused_rev = None
        self.rev = 0

    def begin(self, key, path, old):
        self.key = key
        self.paused_rev = None
        self.rev = old.get('rev', 0)
        self.last = None
        self.name = path[len(ZIDOO_SMB_ROOT+'/'+key[0]+'/'):] if path.startswith('/mnt/smb/') else None

    def store(self, final=False):
        # Caller holds LOCK. After a ViMu return, keep sampling locally
        # without replacing that return until Zidoo really leaves the file.
        h, i = self.key
        seconds, duration = self.last
        with closing(sqlite3.connect(DB)) as db:
            row = db.execute('SELECT rev,seconds,duration FROM progress WHERE torrent=? AND file=?',
                             (h,i)).fetchone()
            rev = row[0] if row else 0
            if final and self.paused_rev is not None and rev != self.paused_rev:
                # Another player returned while the Zidoo picture was frozen.
                return 'conflict'
            if rev != self.rev:
                if manual_revision(db,h,i) > self.rev:
                    return 'conflict'
                if not final:
                    return 'tracking'
            if row and row[1:] == self.last and (not final or
                    db.execute('SELECT MAX(rev) FROM progress').fetchone()[0] == rev):
                return 'tracking'
        t = get(h)
        check(t)
        saved = progress(t, dict(id=i, rev=rev, time=seconds, duration=duration,
                                percent=0, action='save'), zidoo=True, expected_name=self.name)
        self.rev = saved['rev']
        return 'tracking'

    def finish(self):
        if self.last:
            with LOCK:
                self.store(final=True)
        self.clear()

    def observe(self, data):
        point = zidoo_point(data, self.smb)
        if point is None:
            self.finish()
            return 'idle'
        key, seconds, duration, playing = point
        path = data['video']['path']
        if self.key and self.key != key:
            self.finish()
        self.smb = (path,key) if path.startswith('/mnt/smb/') else None
        with LOCK:
            if self.key is None:
                self.begin(key,path,history(key[0]).get(str(key[1]), {}))
            if self.smb and not playing and self.last and self.paused_rev is None:
                # A pause discovered at startup has no preceding live sample.
                # Never save that stale picture over a different player's exit.
                rev = history(key[0]).get(str(key[1]), {}).get('rev',0)
                if (rev == self.rev and seconds >= 5 and duration == self.last[1]
                        and data['video'].get('status') == 0):
                    self.last = (seconds,duration)
                    self.store()
                    rev = self.rev
                self.paused_rev = rev
            if not playing or seconds < 5:
                return 'waiting'
            self.paused_rev = None
            self.last = (seconds, duration)
            return self.store()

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
    tracker = ACTIVE_TRACKER = ZidooTracker()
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

def with_counts(t, metadata=None):
    data = snapshot(t)
    h = t['hash']
    data.update((metadata if metadata is not None else library_metadata([h]))[h])
    if PICK in flags(t) or t['state'] in ('metaDL','forcedMetaDL','allocating','checkingResumeData'):
        return data
    series = data['key'].startswith('ln-tv-')
    stamp = (t.get('added_on'), bool(data['history']), series, t['progress'], t['size'], t['state'])
    saved = counts_cache.get(h)
    if saved and saved[0] == stamp and saved[1] > time.monotonic():
        data.update(saved[2])
    else:
        try:
            manifest = files(h)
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
                                        online=online_candidate(t,f,data['key'])) for f,ok in zip(videos,ready)]
            if series and not PREVIEW and len(all_videos)>len(videos):
                stats['extras'] = [dict(id=f['index'],name=f['name']) for f in all_videos if f['priority']==0]
            data.update(stats)
            ttl = 120 if stats['total'] and stats['ready'] == stats['total'] and not stats.get('left') else 10
            counts_cache[h] = (stamp, time.monotonic()+ttl, stats)
        except (Issue, urllib.error.HTTPError):
            counts_cache.pop(h, None)
    return data

def discard(h, t, d):
    check(d.get('confirm') is True, 'Подтвердите удаление незавершённого выбора')
    check_selection(t, d)
    check(not mixed_selection(t), DRAFT_WARNING)
    check(PICK in flags(t) and t['state'] in ('stoppedDL','pausedDL','metaDL','forcedMetaDL','queuedDL','error') and t['progress']==0
          and t.get('completed',0)==0, 'Можно убрать только остановленную задачу без скачанных данных')
    check(not any(f['progress']>0 for f in files(h)), 'В раздаче уже есть загруженные файлы')
    # Re-check after the file query in case another client started it.
    current = get(h)
    check(current and PICK in flags(current) and not mixed_selection(current)
          and current['state']==t['state'] and current['progress']==0
          and current.get('completed',0)==0 and current.get('added_on')==t.get('added_on'),
          'Задача изменилась. Обновите список.')
    q('delete', dict(hashes=h, deleteFiles='false'))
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
        expired = [(h, token) for h, (token, _, until) in selections.items() if until<=time.monotonic()]
    for h, token in expired:
        with LOCK:
            if not selections.get(h) or selections[h][0]!=token:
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
    now = time.monotonic()
    for k in list(reviews):
        if reviews[k][0] <= now:
            del reviews[k]
    if len(reviews) >= 64:
        reviews.pop(next(iter(reviews)))
    token = secrets.token_urlsafe(24)
    reviews[token]=(now+120,key,list(hashes),card,tuple(map(signature,rows)))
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
    expires,key,hashes,card,expected = reviews.pop(token)
    check(time.monotonic() < expires, 'Подтверждение устарело. Откройте меню заново.')
    rows = delete_targets(key, hashes, card)
    check(expected==tuple(map(signature,rows)), 'Список файлов изменился. Ничего не удалено.')
    q('delete',dict(hashes='|'.join(hashes),deleteFiles='true'))
    for h in hashes:
        pending_starts.pop(h,None)
        counts_cache.pop(h,None)
        totals_cache.pop(h,None)
    for _ in range(15):
        if not any(t['hash'] in hashes for t in q('info?category=lampa' if card else 'info?hashes='+hashes[0])):
            return dict(ok=True)
        time.sleep(.15)
    raise Issue('Удаление ещё не подтверждено qBittorrent. Обновите список.')

# A mutation may partly succeed even when its HTTP response is lost.
# Increment under LOCK before the first write to invalidate in-flight reads.
CATALOG_WRITES = {'add','choose','resume','discard','delete','season'}
catalog_revision = 0

def list_catalog(d):
    scope = d.get('scope')
    for _ in range(3):
        with LOCK:
            revision = catalog_revision
            torrents = [t for t in q('info?category=lampa&sort=added_on&reverse=true') if owned(t) and visible(t)]
            live = {t['hash'] for t in torrents}
            for cache in (counts_cache,totals_cache,pending_starts):
                for h in cache.keys() - live:
                    cache.pop(h,None)
        # One SQLite snapshot per list. Never hold the qBittorrent lock here.
        metadata = library_metadata(live) if scope is None else None
        rows = []
        for t in torrents:
            # Yield to stream authorization and position saves between tasks.
            with LOCK:
                if revision != catalog_revision:
                    break
                if scope is None:
                    rows.append(with_counts(t,metadata))
                else:
                    rows.append(dict(snapshot(t), **selection_totals(t)))
        else:
            pending = pending_bytes(rows)
            if scope is not None:
                rows = [row for row in rows if (row['key'] or 'hash-'+row['hash']) == scope]
                revisions = library_metadata((row['hash'] for row in rows), summary=True)
                for row in rows:
                    row.update(revisions[row['hash']])
            result = dict(items=rows, free=disk_free(), pendingBytes=pending, instance=INSTANCE)
            if scope == '':
                result['existing'] = d.get('hash') in live
            with LOCK:
                if revision == catalog_revision:
                    return result
    raise Unavailable('Список загрузок изменился. Обновите его ещё раз.')

PREVIEW_ROUTES={'list','files','progress','playback','season','zidoo','status'}
def service_status():
    return dict(version=VERSION, preview=PREVIEW, zidoo=ZIDOO_STATE, catalog='qBittorrent')

def dispatch(route, d):
    global catalog_revision
    check(not PREVIEW or route in PREVIEW_ROUTES,'Параллельная версия не изменяет загрузки')
    if route in CATALOG_WRITES:
        catalog_revision += 1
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
        return list_catalog(d)
    if route == 'add':
        return add(d)
    h = d.get('hash')
    t = get(h)
    check(t, 'Загрузка больше не найдена')
    if mixed_selection(t):
        check(route=='files' and not d.get('selection'), DRAFT_WARNING)
        return dict(snapshot(t), instance=INSTANCE, files=[], **library_metadata([h])[h])
    if route == 'resume':
        if d.get('retryStart') is True:
            check(snapshot(t).get('startPending'), 'Состояние раздачи изменилось')
            wanted = pending_starts[h][1]
            fs = files(h)
            check({f['index'] for f in fs if f['priority']>0}==wanted, DRAFT_WARNING)
            check_space(t,bytes_needed(fs,wanted))
            current = get(h)
            check(current and snapshot(current).get('startPending'), 'Состояние раздачи изменилось')
            check({f['index'] for f in files(h) if f['priority']>0}==wanted, DRAFT_WARNING)
            counts_cache.pop(h,None)
            return start_selected(current,wanted)
        if d.get('retrySelection') is True:
            check(PICK not in flags(t) and t['state'] in SEEDING, 'Состояние раздачи изменилось')
            fs = files(h)
            check(selection_totals(t,fs).get('selectionStuck'), 'Нет ожидающих файлов')
            counts_cache.pop(h,None)
            return verify_download(h,t,{f['index'] for f in fs if f['priority']>0},True)
        check(t['state']=='error' and PICK not in flags(t),
              'Состояние изменилось. Возобновить можно только раздачу с ошибкой.')
        fs = files(h)
        wanted = {f['index'] for f in fs if f['priority']>0}
        needed = bytes_needed(fs,wanted) if fs else remaining(t)
        check_space(t,max(1,needed))
        current = get(h)
        check(current and current.get('added_on')==t.get('added_on') and
              current['state']=='error' and PICK not in flags(current), 'Состояние раздачи изменилось')
        check({f['index'] for f in files(h) if f['priority']>0}==wanted, DRAFT_WARNING)
        q('start', dict(hashes=h))
        counts_cache.pop(h, None)
        return dict(ok=True)
    if route == 'season':
        n = d.get('season')
        check(snapshot(t)['key'].startswith('ln-tv-') and PICK not in flags(t))
        check(type(n) is int and -1 <= n <= 999)
        with closing(sqlite3.connect(DB)) as db, db:
            if n == -1:
                db.execute('DELETE FROM seasons WHERE torrent=?',(h,))
            else:
                db.execute('INSERT OR REPLACE INTO seasons VALUES (?,?)',(h,n))
        return dict(ok=True)
    if route == 'progress':
        return progress(t,d)
    if route == 'online':
        return online(t,d)
    if route == 'discard':
        return discard(h, t, d)
    if route == 'choose':
        if PICK in flags(t) or d.get('selection'):
            check_selection(t,d)
        counts_cache.pop(h, None)
        totals_cache.pop(h, None)
        result = selected(h, t, d.get('ids'))
        selections.pop(h,None)
        return result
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
    data.update(library_metadata([h])[h])
    data['files'] = []
    if t['state'] not in ('metaDL','forcedMetaDL','allocating','checkingResumeData') and (
            t['state'] != 'queuedDL' or (not data['pick'] and t['size'] > 0)):
        manifest = files(h)
        if data['pick']:
            data['fileCount'] = len(manifest)
        else:
            data.update(selection_totals(t,manifest))
        for f in manifest:
            if video(f) or Path(f['name']).suffix.lower() in ('.srt','.ass','.ssa','.vtt','.sub','.idx','.mka','.ac3','.dts'):
                ready = playable(t, f)
                data['files'].append(dict(id=f['index'], name=f['name'], size=f['size'],
                    progress=f['progress'], priority=f['priority'], video=video(f),
                    online=online_candidate(t,f,data['key']),
                    url='/_nas/play/%s/%s/%s/%s' % (h, f['index'], ticket(h,f['index']),
                        quote(Path(f['name']).name)) if ready else ''))
    return data

class Handler(BaseHTTPRequestHandler):
    def end_headers(self):
        if self.headers.get('Origin') in ORIGINS:
            self.send_header('Access-Control-Allow-Origin', self.headers['Origin'])
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', f'{CLIENT_HEADER}, {LEGACY_HEADER}, Content-Type, Range')
            self.send_header('Access-Control-Max-Age', '300')
        super().end_headers()

    def do_OPTIONS(self):
        if self.headers.get('Origin') not in ORIGINS or self.headers.get('Host') != WEB_HOST:
            return self.reply(dict(error='Origin denied'),403)
        self.reply(b'',204)

    def log_message(self, *args):
        pass
    def reply(self, data, status=200, mime='application/json'):
        if not isinstance(data, bytes):
            data = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', mime + '; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    def serve(self):
        path = urlsplit(self.path).path
        if self.command in ('HEAD','GET'):
            if path in ('/lampa-vault.js', '/lampa-nas.js'):
                return self.reply(plugin().encode(), mime='application/javascript')
            if path == '/_nas/health':
                return self.reply(dict(service_status(), ok=True, torrserver=TORRSERVER_MODE,
                                       home_sync=bool(SYNC_ORIGIN), password_set=bool(PASSWORD), qbt_authenticated=qbt.auth,
                                       data_mounted=ROOT.is_dir()))
            m = PLAY_PATH.fullmatch(path)
            check(m)
            with LOCK:
                uri, mime = stream(m[1], int(m[2]), m[3])
                if self.command=='GET':
                    wake_zidoo(self.headers.get('X-Real-IP'))
            self.send_response(200)
            print('NAS stream authorized')
            self.send_header('X-Accel-Redirect', uri)
            self.send_header('Content-Type', mime)
            self.end_headers()
            return
        client = self.headers.get(CLIENT_HEADER, self.headers.get(LEGACY_HEADER))
        check(client == '1' and self.headers.get_content_type() == 'application/json')
        host = self.headers.get('Host','')
        check(host == WEB_HOST and
              self.headers.get('Origin') in ORIGINS, 'Адрес Lampa не разрешён на сервере 2.0')
        check(not PREVIEW or path in {'/_nas/'+r for r in PREVIEW_ROUTES},
              'В бете доступен просмотр. Изменения загрузок отключены.')
        n = int(self.headers.get('Content-Length','0'))
        check(0 < n <= 12000000)
        if path=='/_nas/sync':
            check(SYNC_ORIGIN and self.headers.get('Origin')==SYNC_ORIGIN and n<=1048576,
                  'Синхронизация для этого адреса не разрешена')
        d = json.loads(self.rfile.read(n))
        if path=='/_nas/sync' and isinstance(d,dict):
            # SQLite serializes writers. No need to queue behind a slow torrent client.
            return self.reply(home_sync(d))
        if path=='/_nas/zidoo' and isinstance(d,dict):
            return self.reply(zidoo_open(d))
        check(isinstance(d, dict) and path in ('/_nas/status','/_nas/nnm-check','/_nas/parser','/_nas/list','/_nas/season','/_nas/playback','/_nas/progress','/_nas/online','/_nas/files','/_nas/choose','/_nas/resume','/_nas/add','/_nas/discard','/_nas/review','/_nas/delete'))
        # Do not block playback, history or qBittorrent while Lampac responds.
        if path=='/_nas/nnm-check':
            return self.reply(resolve_nnm(d,True))
        if path=='/_nas/add' and 'topic' in d:
            d = resolve_nnm(d,False)
        route = path[6:]
        if route=='progress':
            sync_before_return(d)
        if route in ('list','status','parser','playback'):
            result = dispatch(route, d)
        else:
            with LOCK:
                try:
                    result = dispatch(route, d)
                except Issue:
                    if route=='progress':
                        print('NAS progress rejected',flush=True)
                    raise
        if route in ('add','choose','discard','delete','resume'):
            print('NAS', route, 'existing' if result.get('existing') else 'ok')
        if route in ('list','files') and smb_enabled():
            result['zidoo'] = self.headers.get('X-Real-IP') == ZIDOO_HOST
        if route == 'files' and d.get('live') is not True:
            print('NAS files', result['state'], round(100*result['progress'],2), '%', 'ready:', sum(bool(f['url']) for f in result['files']))
        return self.reply(result)

    def do_GET(self):
        try:
            self.serve()
        except sqlite3.Error as e:
            print('NAS history error',type(e).__name__,flush=True)
            self.reply(dict(error='Не удалось сохранить историю на NAS'),503)
        except Issue as e:
            self.reply(dict(error=str(e)), e.status)
        except (ValueError,TypeError,KeyError,IndexError):
            self.reply(dict(error='Проверьте данные раздачи и версию qBittorrent'), 400)
        except Exception as e:
            print('NAS:', type(e).__name__, flush=True)
            self.reply(dict(error='Проверьте qBittorrent, доступ к /data и сеть proxy'), 502)
    do_HEAD = do_POST = do_GET

if __name__ == '__main__':
    if TORRSERVER_MODE == 'invalid':
        print('Invalid TORRSERVER_URL, online playback disabled. Use an HTTP(S) base URL without credentials or parameters.', flush=True)
    try:
        init_history()
        print('NAS history ready',flush=True)
        start_zidoo()
        if not PREVIEW:
            threading.Thread(target=picker_worker,daemon=True,name='picker').start()
    except (OSError, sqlite3.Error) as e:
        raise SystemExit('NAS history unavailable: '+type(e).__name__)
    print('Lampa Vault', VERSION, 'QBT_PASSWORD set' if PASSWORD else 'QBT_PASSWORD missing: set it in Portainer', flush=True)
    ThreadingHTTPServer(('127.0.0.1', 8789), Handler).serve_forever()

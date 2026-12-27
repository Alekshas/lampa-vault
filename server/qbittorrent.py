"""One WebUI session and the adapters for magnet, .torrent and local Lampac."""
import base64, hashlib, http.client, http.cookiejar, ipaddress, json, os, re, secrets, time
import urllib.error, urllib.request
from urllib.parse import parse_qsl, urlencode, urlsplit, quote
from errors import Issue, Unavailable, check

HASH = re.compile('[0-9a-f]{40}')


def webui_origin(value):
    # Validate before parsing. URL parsers can silently discard control characters.
    match = re.fullmatch(r'https?://(\[[0-9a-f:.]{2,45}\]|[a-z0-9._-]{1,253})(?::([0-9]{1,5}))?/?',
                         value, re.ASCII | re.IGNORECASE)
    if not match:
        raise ValueError('QBT_URL must be an HTTP(S) origin without credentials or path')
    host, port = match.groups()
    if port and not 1 <= int(port) <= 65535:
        raise ValueError('Invalid QBT_URL port')
    try:
        if host.startswith('['):
            ipaddress.IPv6Address(host[1:-1])
        elif re.fullmatch('[0-9.]+', host):
            ipaddress.IPv4Address(host)
        elif not all(re.fullmatch('[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?', label)
                     for label in host.lower().split('.')):
            raise ValueError()
    except ValueError:
        raise ValueError('Invalid QBT_URL host') from None
    return value.rstrip('/').lower()


def configured_origin():
    return webui_origin(os.getenv('QBT_URL', 'http://qbittorrent:8080'))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Client:
    def __init__(self, user, password, preview):
        self.base = configured_origin()
        self.user, self.password, self.preview = user, password, preview
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}),
            NoRedirect(), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.auth = False
        self.retry = 0

    def request(self, route, fields=None, blob=None):
        if self.preview and route != 'auth/login':
            check(fields is None and blob is None, 'Изменения загрузок в бете отключены')
        headers = {'Referer': self.base + '/', 'Origin': self.base}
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
        req = urllib.request.Request(self.base + '/api/v2/' + route, body, headers)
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
            if not self.password:
                raise Unavailable('Укажите QBT_PASSWORD в переменных стека Portainer')
            if time.monotonic() < self.retry:
                raise Unavailable(login_error if self.retry==float('inf') else
                                  'Сессия WebUI недоступна. Повторите через минуту.')
            self.retry = time.monotonic() + 60
            logged_in = False
            try:
                reply = self.request('auth/login', dict(username=self.user, password=self.password))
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

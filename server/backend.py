"""Lampa Vault HTTP API. The download service owns the shared qBittorrent session."""
import json
import sqlite3
import threading
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from time import monotonic, time_ns
from urllib.parse import urlsplit

import downloads as vault
import history
import infuse
from errors import Conflict, Issue, check
from qbittorrent import resolve_nnm

CLIENT_HEADER = 'X-Lampa-Vault'
EXTERNAL_EVENTS = deque(maxlen=24)
EXTERNAL_LOCK = threading.Lock()


def external_events(data):
    """Keep only recent player lifecycle signals. An empty object reads the snapshot."""
    check(isinstance(data, dict))
    if data:
        check(set(data) == {'event'} and data['event'] in
              ('launch', 'visible', 'restart', 'result', 'saved', 'empty', 'unmatched'))
    with EXTERNAL_LOCK:
        now = monotonic()
        while EXTERNAL_EVENTS and now - EXTERNAL_EVENTS[0][0] >= 3600:
            EXTERNAL_EVENTS.popleft()
        if data:
            EXTERNAL_EVENTS.append((now, time_ns() // 1_000_000, data['event']))
            return dict(ok=True)
        return dict(events=[dict(at=at, event=name) for _, at, name in EXTERNAL_EVENTS])


class Handler(BaseHTTPRequestHandler):
    def end_headers(self):
        if self.headers.get('Origin') in vault.ORIGINS:
            self.send_header('Access-Control-Allow-Origin', self.headers['Origin'])
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', f'{CLIENT_HEADER}, Content-Type, Range')
            self.send_header('Access-Control-Max-Age', '300')
        super().end_headers()

    def do_OPTIONS(self):
        if self.headers.get('Origin') not in vault.ORIGINS or self.headers.get('Host') != vault.WEB_HOST:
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

    def infuse_return(self, token):
        # A browser opened by Infuse has no Lampa Origin or client header.
        # The one-use token is its only authority. Never forward the query.
        check(self.command == 'GET' and self.headers.get('Host') == vault.WEB_HOST
              and vault.SYNC_ORIGIN and not vault.PREVIEW)
        check('prefetch' not in (self.headers.get('Purpose','') + self.headers.get('Sec-Purpose','')).lower())
        try:
            with vault.LOCK:
                status = infuse.finish(token, urlsplit(self.path).query)
        except Conflict:
            status = 'changed'
        except (Issue, ValueError, sqlite3.Error):
            status = 'failed'
        self.send_response(303)
        self.send_header('Location', vault.SYNC_ORIGIN + '/?vault_infuse=' + status)
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def serve(self):
        path = urlsplit(self.path).path
        if self.command in ('HEAD','GET'):
            if path in ('/lampa-vault.js', '/lampa-nas.js'):
                return self.reply(vault.plugin().encode(), mime='application/javascript')
            if path == '/_nas/health':
                return self.reply(dict(vault.service_status(), ok=True, torrserver=vault.TORRSERVER_MODE,
                                       home_sync=bool(vault.SYNC_ORIGIN), password_set=bool(vault.PASSWORD), qbt_authenticated=vault.qbt.auth,
                                       data_mounted=vault.ROOT.is_dir()))
            callback = infuse.RETURN.fullmatch(path)
            if callback:
                return self.infuse_return(callback[1])
            m = vault.PLAY_PATH.fullmatch(path)
            check(m)
            with vault.LOCK:
                uri, mime = vault.stream(m[1], int(m[2]), m[3])
                if self.command=='GET':
                    vault.wake_zidoo(self.headers.get('X-Real-IP'))
            self.send_response(200)
            print('NAS stream authorized')
            self.send_header('X-Accel-Redirect', uri)
            self.send_header('Content-Type', mime)
            self.end_headers()
            return
        client = self.headers.get(CLIENT_HEADER)
        check(client == '1' and self.headers.get_content_type() == 'application/json')
        host = self.headers.get('Host','')
        check(host == vault.WEB_HOST and
              self.headers.get('Origin') in vault.ORIGINS, 'Адрес Lampa не разрешён на сервере 2.0')
        home = path in ('/_nas/sync', '/_nas/external')
        check(not vault.PREVIEW or path in {'/_nas/'+r for r in vault.PREVIEW_ROUTES}
              or (home and vault.SYNC_ORIGIN),
              'Изменения загрузок отключены.')
        n = int(self.headers.get('Content-Length','0'))
        check(0 < n <= 12000000)
        if home:
            check(vault.SYNC_ORIGIN and self.headers.get('Origin')==vault.SYNC_ORIGIN,
                  'Синхронизация для этого адреса не разрешена')
            check(n <= (64 if path=='/_nas/external' else 1048576))
        if path=='/_nas/infuse':
            check(vault.SYNC_ORIGIN and self.headers.get('Origin')==vault.SYNC_ORIGIN and n<=16384)
        if path=='/_nas/source':
            check(vault.SYNC_ORIGIN and self.headers.get('Origin')==vault.SYNC_ORIGIN and n<=1048576)
        d = json.loads(self.rfile.read(n))
        if path=='/_nas/infuse' and isinstance(d,dict):
            with vault.LOCK:
                result = infuse.start(d)
            return self.reply(result)
        if path=='/_nas/external':
            return self.reply(external_events(d))
        if path=='/_nas/sync' and isinstance(d,dict):
            # SQLite serializes writers. No need to queue behind a slow torrent client.
            return self.reply(history.home_sync(vault.DB, d))
        if path=='/_nas/zidoo' and isinstance(d,dict):
            return self.reply(vault.zidoo_open(d))
        check(isinstance(d, dict) and path in ('/_nas/status','/_nas/nnm-check','/_nas/source','/_nas/parser','/_nas/list','/_nas/season','/_nas/season-marks','/_nas/prefer','/_nas/playback','/_nas/progress','/_nas/online','/_nas/files','/_nas/choose','/_nas/cancel','/_nas/resume','/_nas/add','/_nas/discard','/_nas/review','/_nas/unlink','/_nas/delete'))
        # Do not block playback, history or qBittorrent while Lampac responds.
        if path=='/_nas/nnm-check':
            return self.reply(resolve_nnm(d,True))
        if path=='/_nas/add' and 'topic' in d:
            check('archive' not in d and 'restore' not in d)
            d = resolve_nnm(d,False)
        route = path[6:]
        if route=='progress':
            vault.sync_before_return(d)
        if route in ('list','status','parser','playback','season-marks'):
            result = vault.dispatch(route, d)
        else:
            with vault.LOCK:
                try:
                    result = vault.dispatch(route, d)
                except Issue:
                    if route=='progress':
                        print('NAS progress rejected',flush=True)
                    raise
        if route in ('add','choose','cancel','discard','delete','resume'):
            print('NAS', route, 'existing' if result.get('existing') else 'ok')
        if route in ('list','files') and vault.smb_enabled():
            result['zidoo'] = self.headers.get('X-Real-IP') == vault.ZIDOO_HOST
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
    if vault.TORRSERVER_MODE == 'invalid':
        print('Invalid TORRSERVER_URL, online playback disabled. Use an HTTP(S) base URL without credentials or parameters.', flush=True)
    try:
        vault.init_history()
        print('NAS history ready',flush=True)
        vault.start_zidoo()
        if not vault.PREVIEW:
            threading.Thread(target=vault.picker_worker,daemon=True,name='picker').start()
    except (OSError, sqlite3.Error) as e:
        raise SystemExit('NAS history unavailable: '+type(e).__name__)
    print('Lampa Vault', vault.VERSION, 'QBT_PASSWORD set' if vault.PASSWORD else 'QBT_PASSWORD missing: set it in Portainer', flush=True)
    ThreadingHTTPServer(('127.0.0.1', 8789), Handler).serve_forever()

"""Two independent Lampa clients, real HTTP, disposable SQLite only."""
import json
import sqlite3
import subprocess
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from urllib.request import Request, urlopen
from urllib.error import HTTPError

import backend as api
import downloads as b


def main():
    client = 'http://client.test'
    with tempfile.TemporaryDirectory() as folder, api.ThreadingHTTPServer(('127.0.0.1', 0), api.Handler) as http:
        host = '127.0.0.1:' + str(http.server_port)
        url = 'http://' + host
        db = Path(folder) / 'history.sqlite3'

        def sync(data, origin=client, expected=200, route='sync'):
            req = Request(url + '/_nas/' + route, data=json.dumps(data).encode(), headers={
                'Origin': origin, 'X-Lampa-Vault': '1', 'Content-Type': 'application/json'})
            try:
                with urlopen(req, timeout=5) as res:
                    assert res.status == expected
                    return json.load(res)
            except HTTPError as exc:
                assert exc.code == expected, exc.code
                exc.close()

        def external(data, origin=client, expected=200):
            return sync(data, origin, expected, route='external')

        def watch(stamp):
            return dict(key='time:900', at=stamp, value=dict(time=100-stamp, duration=200, percent=(100-stamp)/2))

        with patch.multiple(b, PREVIEW=False, WEB_HOST=host, LAMPA_ORIGIN=url,
                            ORIGINS={url, client}, SYNC_ORIGIN=client, DB=db):
            b.init_history()
            with closing(sqlite3.connect(db)) as conn, conn:
                conn.execute("INSERT INTO progress VALUES(1,'fixture',7,301,1440,21)")
            threading.Thread(target=http.serve_forever, args=(.01,), daemon=True).start()
            try:
                sync(dict(),url,400,route='source')
                with patch.object(b,'q',return_value=[]):
                    selected=dict(hash='ab'*20,key='ln-movie-321',id=1,name='Demo.mp4',size=15)
                    assert sync(selected,route='source')['files']==1
                external({}, url, 400)
                external(dict(event='launch'), url, 400)
                with patch.object(b, 'SYNC_ORIGIN', ''):
                    external({}, expected=400)
                    external(dict(event='launch'), expected=400)
                for bad in ([], None, dict(event='unknown'), dict(event=[]),
                            dict(event='result', url='private'), dict(event='empty', time=45),
                            dict(event='launch', session=12), dict(event='x'*80)):
                    external(bad, expected=400)
                assert external({}) == dict(events=[])
                names = ['launch','visible','restart','result','saved','empty'] * 4
                with patch.object(api, 'monotonic', return_value=20):
                    external(dict(event='empty'))
                    for event in names:
                        assert external(dict(event=event)) == dict(ok=True)
                with patch.object(api, 'monotonic', return_value=3619):
                    records = external({})['events']
                    assert [e['event'] for e in records] == names
                    assert all(set(e)=={'at','event'} and type(e['at']) is int for e in records)
                    assert external({})['events'] == records
                with patch.object(api, 'monotonic', return_value=3620):
                    assert external({}) == dict(events=[])
                print('PASS private external player diagnostics, bounded snapshot and expiry', flush=True)
                read = dict(since=0, changes=[])
                with patch.object(b,'PREVIEW',True):
                    assert not sync(read)['items']
                    sync(read,url,400)
                    with patch.object(b,'SYNC_ORIGIN',''):
                        sync(read,expected=400)
                sync(read, url, 400)
                with patch.object(b, 'SYNC_ORIGIN', ''):
                    sync(read, expected=400)
                for bad in [dict(since=-1, changes=[]), dict(since=0, changes=[watch(1)]*101),
                            dict(since=0, changes=[watch(1), watch(101)]),
                            dict(since=0, changes=[dict(key='book:12', at=1, value=None)], seed=True)]:
                    sync(bad, expected=400)
                assert not sync(read)['items']
                with ThreadPoolExecutor(5) as pool:
                    list(pool.map(lambda n: sync(dict(since=0, changes=[watch(n)])), range(1, 41)))
                res = sync(read)
                assert res['items'][0][1]['time'] == 60
                stale = sync(dict(since=res['since'], changes=[watch(3)]))
                assert stale == dict(res, now=stale['now'])
                assert sync(dict(since=res['since']+1, changes=[]))['reset']
                print('PASS 40 overlapping HTTP writes, rewind, invalid batches, cursor reset and origin guard', flush=True)
                subprocess.run(['node', 'test_sync.js', url, client], check=True, timeout=35)
                b.init_history()
                with closing(sqlite3.connect(db)) as conn:
                    assert conn.execute('PRAGMA integrity_check').fetchone() == ('ok',)
                    assert conn.execute('SELECT * FROM progress').fetchall() == [(1, 'fixture', 7, 301, 1440, 21)]
                    assert conn.execute('SELECT COUNT(*) FROM home_sync').fetchone()[0] > 100
                print('PASS restart, SQLite integrity and independent download history')
            finally:
                http.shutdown()


if __name__ == '__main__':
    main()

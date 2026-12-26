"""Executed in a fresh container with no network except loopback."""
import http.client
import json
import subprocess
import sys
import time
from pathlib import Path

def request(path,method='GET',origin='http://127.0.0.1:9118'):
    conn=http.client.HTTPConnection('127.0.0.1',9121,timeout=3)
    try:
        conn.request(method,path,'{}' if method=='POST' else None,
                     {'Origin':origin,'X-Lampa-Vault':'1','Content-Type':'application/json'})
        with conn.getresponse() as r:
            if r.status in (200,204):
                assert r.getheader('Access-Control-Allow-Origin')==origin
            return r.status,r.read()
    finally:
        conn.close()

server=subprocess.Popen([sys.executable,'-B','-u','start.py'])
try:
    for _ in range(100):
        if server.poll() is not None:
            raise RuntimeError('Container startup failed')
        try:
            code,body=request('/_nas/health')
            if code==200:
                break
        except OSError:
            pass
        time.sleep(.1)
    else:
        raise RuntimeError('No health response within 10 seconds')
    assert json.loads(body)['version']==Path('VERSION').read_text().strip()
    assert Path('/state/history-v2.sqlite3').is_file()
    code,js=request('/lampa-vault.js')
    assert code==200 and b'__lampaVault' in js and b'NAS_V2_CONFIG' not in js
    assert request('/lampa-nas.js')==(200,js)
    assert b'"server":"http://127.0.0.1:9121"' in js and b'http://127.0.0.1:9118' in js
    assert request('/')[0]==404
    assert request('/_nas/status','OPTIONS')[0]==204
    assert request('/_nas/status','POST')[0]==200
    assert request('/_nas/status','OPTIONS','http://other.test')[0]==403
    assert request('/_nas/delete','POST')[0]==400
    assert request('/_nas_file/private')[0]==404
    subprocess.run([sys.executable,'-B','start.py','--health'],check=True)
finally:
    server.terminate()
    server.wait(timeout=8)

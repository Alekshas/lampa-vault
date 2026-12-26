"""Lampa Vault extension and media service. Lampac runs independently."""
import http.client
import ipaddress
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import closing

def preserve_history(path):
    """Only for the existing home volume. Never bootstrap from beta.1 or preview."""
    snapshot=path.with_name('history-v2.before-beta.3.sqlite3')
    with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)) as db:
        if db.execute('PRAGMA quick_check').fetchall()!=[('ok',)]:
            raise RuntimeError('Invalid Lampa Vault history')
        # A fresh or mis-mounted DB must not silently replace the working one.
        for table in ('progress','seasons','manual_changes','imports'):
            db.execute('SELECT 1 FROM '+table+' LIMIT 1')
        if snapshot.exists():
            return
        with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
            target=Path(tmp)/snapshot.name
            with closing(sqlite3.connect(target)) as backup:
                db.backup(backup)
                if backup.execute('PRAGMA quick_check').fetchall()!=[('ok',)]:
                    raise RuntimeError('Invalid Lampa Vault backup')
            os.link(target,snapshot)
        print('NAS history snapshot ready',flush=True)

def nginx_config():
    from backend import WEB_HOST, ORIGINS
    config=Path('nginx.conf').read_text()
    params=dict(NAS_HOST=WEB_HOST,
                NAS_SUBNET=str(ipaddress.IPv4Network(os.environ['NAS_SUBNET'])),
                NAS_GATEWAY=str(ipaddress.IPv4Address(os.environ['NAS_GATEWAY'])),
                CORS_MAP='\n    '.join('"%s" $http_origin;' % x for x in sorted(ORIGINS)))
    for k,v in params.items():
        config=config.replace('${'+k+'}',v)
    return config

def health():
    c=http.client.HTTPConnection('127.0.0.1',9121,timeout=3)
    try:
        c.request('GET','/_nas/health',headers={'Host':os.environ['NAS_HOST']})
        r=c.getresponse()
        return r.status==200 and json.load(r)['ok']
    finally:
        c.close()

def main():
    if '--health' in sys.argv:
        return 0 if health() else 1
    os.umask(0o077)
    conf=Path('/tmp/lampa-v2.conf')
    conf.write_text(nginx_config())
    nginx=['nginx','-e','stderr','-c',str(conf)]
    subprocess.run(nginx+['-t'],check=True)
    if '--check' in sys.argv:
        return 0
    if os.getenv('REQUIRE_HISTORY')=='1':
        from backend import DB
        preserve_history(DB)
    children=[]
    def stop(*_):
        raise SystemExit(0)
    signal.signal(signal.SIGTERM,stop)
    signal.signal(signal.SIGINT,stop)
    try:
        children.append(subprocess.Popen([sys.executable,'-B','-u','backend.py']))
        children.append(subprocess.Popen(nginx+['-g','daemon off;']))
        while all(child.poll() is None for child in children):
            time.sleep(.5)
        return 1
    finally:
        for child in reversed(children):
            if child.poll() is None:
                child.terminate()
        for child in children:
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()

if __name__=='__main__':
    sys.exit(main())

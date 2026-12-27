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

def preserve_history(path, required=True):
    """Keep one verified pre-migration snapshot per schema, even across restarts."""
    from history import HISTORY_SCHEMA, validate_history
    snapshot=path.with_name(f'{path.stem}.before-schema-{HISTORY_SCHEMA}{path.suffix}')
    if not required and not path.exists() and not snapshot.exists():
        return
    def reader(file):
        return closing(sqlite3.connect(file.resolve().as_uri()+'?mode=ro',uri=True))
    with reader(path) as db:
        db.execute('BEGIN')
        validate_history(db)
        if snapshot.exists():
            with reader(snapshot) as backup:
                validate_history(backup)
            return
        with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
            target=Path(tmp)/snapshot.name
            with closing(sqlite3.connect(target)) as backup:
                db.backup(backup)
                # The published file must stand alone even when the source uses WAL.
                backup.execute('PRAGMA journal_mode=DELETE').fetchone()
                validate_history(backup)
            os.link(target,snapshot)
        print('NAS history snapshot ready',flush=True)

def nginx_config():
    from settings import WEB_HOST, ORIGINS
    config=Path('nginx.conf').read_text()
    gateway=os.getenv('NAS_GATEWAY','').strip()
    params=dict(NAS_HOST=WEB_HOST,
                NAS_SUBNET=str(ipaddress.IPv4Network(os.environ['NAS_SUBNET'])),
                GATEWAY_RULE=f'allow {ipaddress.IPv4Address(gateway)};' if gateway else '',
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
    from settings import DB, REQUIRE_HISTORY
    preserve_history(DB, REQUIRE_HISTORY)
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

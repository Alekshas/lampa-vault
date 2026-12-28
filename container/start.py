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
    """Keep a verified pre-migration snapshot. Never overwrite an earlier copy."""
    from history import HISTORY_SCHEMA, migration_pending, validate_history
    snapshot=path.with_name(f'{path.stem}.before-schema-{HISTORY_SCHEMA}{path.suffix}')
    if not required and not path.exists() and not any(path.parent.glob(f'{path.stem}.before-schema-*{path.suffix}')):
        return
    def reader(file):
        return closing(sqlite3.connect(file.resolve().as_uri()+'?mode=ro',uri=True))
    with reader(path) as db:
        db.execute('BEGIN')
        validate_history(db)
        pending=migration_pending(db)
        if snapshot.exists():
            with reader(snapshot) as backup:
                validate_history(backup)
            if not pending:
                return
            # A previous attempt may have made its copy, then failed before
            # migration. The old container may have recorded more playback.
            snapshot=snapshot.with_name(f'{snapshot.stem}-{time.time_ns()}{path.suffix}')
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
    from gateway import gateway_address
    from settings import WEB_HOST, ORIGINS, SYNC_ORIGIN, flag
    config=Path('nginx.conf').read_text()
    gateway=gateway_address(os.getenv('NAS_GATEWAY',''))
    params=dict(NAS_HOST=WEB_HOST,
                NAS_SUBNET=str(ipaddress.IPv4Network(os.environ['NAS_SUBNET'])),
                GATEWAY_RULE=f'allow {gateway};' if gateway else '',
                CORS_MAP='\n    '.join('"%s" $http_origin;' % x for x in sorted(ORIGINS)))
    params['HOME_PROXY']=''
    if flag('HOME_PROXY'):
        from qbittorrent import configured_origin
        from urllib.parse import urlsplit
        host, _, port=WEB_HOST.partition(':')
        ip=str(ipaddress.IPv4Address(host))
        if port!='9121' or f'http://{ip}:9118' not in ORIGINS:
            raise ValueError('HOME_PROXY requires NAS_IP:9121 and Lampa on the same IPv4 address at 9118')
        # This optional WebUI must only forward to the designated Docker service.
        qbt=configured_origin()
        dest=urlsplit(qbt)
        if dest.scheme!='http' or dest.hostname!='qbittorrent':
            raise ValueError('HOME_PROXY requires an internal http://qbittorrent origin')
        params.update(HOME_PROXY=Path('home-proxy.conf').read_text().rstrip(),
                      PROFILE_SYNC='1' if SYNC_ORIGIN == f'http://{ip}:9118' else '0',
                      HOME_IP=ip,HOME_IP_PATTERN=ip.replace('.','[.]'),
                      QBT_HOST=dest.netloc,QBT_URL=qbt)
    for k,v in params.items():
        config=config.replace('${'+k+'}',v)
    return config

def health():
    from settings import WEB_HOST
    c=http.client.HTTPConnection('127.0.0.1',9121,timeout=3)
    try:
        c.request('GET','/_nas/health',headers={'Host':WEB_HOST})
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

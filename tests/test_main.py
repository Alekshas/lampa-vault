"""Check the three-service stack against beta.23 with disposable history."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from unittest.mock import patch

import downloads as b
from start import preserve_history


def config(file, **overrides):
    env=dict(os.environ,QBT_USER='admin',NAS_IP='192.168.10.20',QBT_PASSWORD='raw:example')
    env.pop('LAMPA_ZIDOO_HOST',None)
    env.update(overrides)
    return json.loads(subprocess.check_output(
        ['docker','compose','-p','lampac','-f',file,'config','--format','json'],env=env))


def check_stack():
    old=config('fixtures/lampac-beta23.yml')
    current=config('fixtures/lampac.yml')
    services=current['services']
    assert set(services)=={'lampac','lampa-vault','qbittorrent'}
    for service in services.values():
        assert not service.get('expose') and not service.get('labels')
    for previous_name,name in (('lampac','lampac'),('lampa-qbt','qbittorrent')):
        previous=old['services'][previous_name]
        updated=services[name]
        assert previous['image']==updated['image'] and not updated.get('ports')
        assert updated.get('environment')==previous.get('environment')
        assert set(previous['networks'])==set(updated['networks'])
        assert updated['volumes']==[v for v in previous['volumes'] if v['target'].rstrip('/')!='/opt/lampac']
    assert 'aliases' not in (services['qbittorrent']['networks']['qbt'] or {})
    assert current['volumes']==old['volumes']
    nas=services['lampa-vault']
    previous=old['services']['lampa-vault']
    assert nas['image']=='ghcr.io/alekshas/lampa-vault:'+b.VERSION
    assert nas['networks'].keys()=={'default','qbt'}
    assert nas['read_only'] and 'user' not in nas
    assert nas['volumes']==previous['volumes']
    ports=lambda rows: sorted((p['host_ip'],p['published'],p['target']) for p in rows)
    assert ports(nas['ports'])==ports(previous['ports']+old['services']['lampa-web']['ports'])
    assert {p['target'] for p in nas['ports']}=={9118,9121,9122}
    env=nas['environment']
    assert 'LAMPA_URL' not in env and 'NAS_HOST' not in env
    assert 'QBT_USER' not in env and 'TORRSERVER_URL' not in env
    assert env['LAMPA_SYNC']==env['HOME_PROXY']==env['REQUIRE_HISTORY']==env['ALLOW_DOWNLOADS']=='true'
    for name in ('NAS_SUBNET','QBT_PASSWORD','ZIDOO_HOST','ZIDOO_SMB_ROOT'):
        assert env[name]==previous['environment'][name],name
    other=config('fixtures/lampac.yml',NAS_IP='10.1.1.2')['services']['lampa-vault']
    assert all(p['host_ip']=='10.1.1.2' for p in other['ports'])
    assert other['environment']['ZIDOO_SMB_ROOT'].startswith('/mnt/smb/10.1.1.2#')
    assert env['NAS_GATEWAY']=='auto'
    # The Mac has no Linux routing table. Use the previous explicit gateway here.
    env['NAS_GATEWAY']=previous['environment']['NAS_GATEWAY']
    assert current['volumes']['lampa_history_v2']['external']
    subprocess.run([sys.executable,'-B','-c',"""
import start,downloads as b
assert not b.PREVIEW and b.PASSWORD=='example' and b.USER=='admin' and b.TORRSERVER_MODE=='lampa'
assert b.WEB_HOST=='192.168.10.20:9121'
assert b.ORIGINS=={'http://192.168.10.20:9118','http://192.168.10.20:9121'}
conf=start.nginx_config()
assert 'sub_filter' not in conf and 'add_after_body' not in conf and 'lampac:9118' in conf
assert 'listen 9118;' in conf and 'listen 9122;' in conf and 'proxy_set_header Upgrade' in conf
assert 'qbittorrent:8080' in conf and 'deny all;' in conf and '${' not in conf
assert 'set $profile_route "1:$arg_lampac_native"' in conf
from unittest.mock import patch
with patch('settings.SYNC_ORIGIN',''):
    assert 'set $profile_route "0:$arg_lampac_native"' in start.nginx_config()
import os
os.environ['QBT_URL']='http://qbittorrent:9122'
assert 'qbittorrent:9122' in start.nginx_config()
os.environ['QBT_URL']='http://untrusted.test'
try:
    start.nginx_config()
except ValueError: pass
else: raise AssertionError('Proxy must only forward to the qBittorrent service')
os.environ.pop('HOME_PROXY')
os.environ.pop('NAS_GATEWAY')
public=start.nginx_config()
assert 'lampac:' not in public and 'listen 9122' not in public and 'listen 9118' not in public
assert '172.30.0.1' not in public and 'deny all;' in public
assert 'listen 9121;' in conf and 'proxy_pass http://127.0.0.1:8789' in conf
assert all(origin in conf for origin in b.ORIGINS)
assert 'allow 192.168.10.0/24;' in conf and 'allow 172.30.0.1;' in conf
js=b.plugin()
assert '"preview":false' in js and '"zidoo":true' in js and '"server":"http://192.168.10.20:9121"' in js
assert 'example' not in js and all(origin in js for origin in b.ORIGINS)
"""],check=True,env=env)
    print('PASS 9118/9121/9122 gateway, isolated public mode, preserved beta.23 settings and volumes')


def check_history():
    with tempfile.TemporaryDirectory() as folder:
        path=Path(folder)/'history-v2.sqlite3'
        snapshot=path.with_name(f'history-v2.before-schema-{b.store.HISTORY_SCHEMA}.sqlite3')
        def reject():
            try:
                preserve_history(path)
            except (RuntimeError,sqlite3.Error):
                return
            raise AssertionError('Refused to guard missing or invalid database')
        reject()
        assert not path.exists()
        path.write_bytes(b'bad sqlite')
        reject()
        assert not snapshot.exists()
        path.unlink()
        with patch.object(b,'DB',path):
            b.init_history()
            with closing(sqlite3.connect(path)) as db,db:
                db.execute("INSERT INTO progress VALUES (19,'demo',7,660,1440,46)")
                db.execute("INSERT INTO manual_changes VALUES ('demo',7,12)")
                db.execute("INSERT INTO seasons VALUES ('demo',3)")
                db.execute('INSERT INTO imports VALUES(1)')
            before=path.read_bytes()
            preserve_history(path)
            assert path.read_bytes()==before
            saved=snapshot.read_bytes()
            b.init_history()
            with closing(sqlite3.connect(path)) as db,db:
                db.execute('ATTACH DATABASE ? AS backup',(str(snapshot),))
                for table in ('progress','manual_changes','seasons','imports','sqlite_sequence'):
                    assert db.execute('SELECT * FROM main.'+table).fetchall()==db.execute('SELECT * FROM backup.'+table).fetchall()
                db.execute('UPDATE progress SET seconds=500')
            preserve_history(path)
            assert snapshot.read_bytes()==saved and b.history('demo')['7']['time']==500
    print('PASS existing history, manual edits, seasons, backup, restart and missing-volume guard')


if __name__=='__main__':
    check_stack()
    check_history()

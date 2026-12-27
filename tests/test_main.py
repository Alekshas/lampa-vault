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
    env=dict(os.environ,QBT_USER='test',QBT_PASSWORD='raw:example')
    env.pop('LAMPA_ZIDOO_HOST',None)
    env.update(overrides)
    return json.loads(subprocess.check_output(
        ['docker','compose','-p','lampac','-f',file,'config','--format','json'],env=env))


def check_stack():
    old=config('fixtures/lampac-beta23.yml')
    current=config('fixtures/lampac.yml')
    services=current['services']
    assert set(services)=={'lampac','lampa-vault','lampa-qbt'}
    for service in services.values():
        assert service['labels']['com.centurylinklabs.watchtower.enable']=='false'
    for name in ('lampac','lampa-qbt'):
        assert old['services'][name]==services[name] and not services[name].get('ports')
    assert current['volumes']==old['volumes']
    nas=services['lampa-vault']
    previous=old['services']['lampa-vault']
    assert nas['image']=='ghcr.io/alekshas/lampa-vault:'+b.VERSION
    assert nas['networks'].keys()=={'default','qbt'}
    assert nas['read_only'] and nas['user']=='1000:1000'
    assert nas['volumes']==previous['volumes']
    ports=lambda rows: sorted((p['host_ip'],p['published'],p['target']) for p in rows)
    assert ports(nas['ports'])==ports(previous['ports']+old['services']['lampa-web']['ports'])
    assert {p['target'] for p in nas['ports']}=={9118,9121,9122}
    env=nas['environment']
    assert env['LAMPA_URL']==previous['environment']['EXTRA_ORIGINS']==previous['environment']['LAMPA_SYNC_ORIGIN']
    assert env['LAMPA_SYNC']=='true' and env['HOME_PROXY']=='1'
    for name in ('NAS_HOST','NAS_GATEWAY','NAS_SUBNET','QBT_USER','QBT_PASSWORD','ZIDOO_HOST','ZIDOO_SMB_ROOT',
                 'REQUIRE_HISTORY','PREVIEW','TORRSERVER_URL'):
        assert env[name]==previous['environment'][name],name
    assert env['REQUIRE_HISTORY']=='1' and env['PREVIEW']=='0'
    assert config('fixtures/lampac.yml',LAMPA_ZIDOO_HOST='')['services']['lampa-vault']['environment']['ZIDOO_HOST']==''
    assert config('fixtures/lampac.yml',TORRSERVER_URL='http://media.test:8090')['services']['lampa-vault']['environment']['TORRSERVER_URL']=='http://media.test:8090'
    assert current['volumes']['lampa_history_v2']['external']
    subprocess.run([sys.executable,'-B','-c',"""
import start,downloads as b
assert not b.PREVIEW and b.PASSWORD=='example'
assert b.WEB_HOST=='192.168.10.20:9121'
assert b.ORIGINS=={'http://192.168.10.20:9118','http://192.168.10.20:9121'}
conf=start.nginx_config()
assert 'sub_filter' not in conf and 'add_after_body' not in conf and 'lampac:9118' in conf
assert 'listen 9118;' in conf and 'listen 9122;' in conf and 'proxy_set_header Upgrade' in conf
assert 'qbittorrent:8080' in conf and 'deny all;' in conf and '${' not in conf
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
        snapshot=path.with_name('history-v2.before-schema-1.sqlite3')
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

"""Check the split stack and the upgrade from beta.2 without opening the real volume."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from unittest.mock import patch

import backend as b
from start import preserve_history


def config(file, **overrides):
    env=dict(os.environ,QBT_USER='test',QBT_PASSWORD='raw:example')
    env.pop('LAMPA_ZIDOO_HOST',None)
    env.update(overrides)
    return json.loads(subprocess.check_output(
        ['docker','compose','-p','lampac','-f',file,'config','--format','json'],env=env))


def check_stack():
    old=config('fixtures/lampac-beta2.yml')
    current=config('fixtures/lampac.yml')
    services=current['services']
    assert set(services)=={'lampac','lampa-web','lampa-vault','lampa-qbt'}
    for service in services.values():
        assert service['labels']['com.centurylinklabs.watchtower.enable']=='false'
    previous=old['services']['lampa-web']
    assert services['lampac']['pull_policy']=='never'
    assert services['lampac']['image']==old['services']['lampac']['image']
    mounts=services['lampac']['volumes']
    assert all(v in mounts for v in old['services']['lampac']['volumes'])
    assert any(v['type']=='volume' and v['source']=='lampac_home' and v['target']=='/home' for v in mounts)
    assert current['volumes']['lampac_home']['name']=='lampac_lampac_home'
    web=services['lampa-web']
    assert web['image'].startswith('nginx:') and web['depends_on'].keys()=={'lampac'}
    assert not web.get('volumes') and not web.get('environment')
    assert web['networks'].keys()=={'default','qbt'}
    assert sorted((p['published'],p['target']) for p in web['ports'])==[('9118',9118),('9122',9122)]
    assert all(p['host_ip']==previous['ports'][0]['host_ip'] for p in web['ports'])
    conf=web['entrypoint'][-1]
    assert 'lampac:9118' in conf and 'proxy_set_header Upgrade' in conf
    assert 'sub_filter' not in conf and 'location = /lampa-vault.js { return 404; }' in conf
    assert 'location = /lampa-nas.js { return 404; }' in conf
    assert 'location ^~ /_nas/ { return 404; }' in conf
    nas=services['lampa-vault']
    assert nas['image']=='ghcr.io/alekshas/lampa-vault:'+b.VERSION
    assert nas['networks'].keys()=={'default','qbt'}
    for component in (nas,web):
        assert component['read_only'] and component['user']=='1000:1000'
    port,=nas['ports']
    assert port['published']=='9121' and port['target']==9121
    env=nas['environment']
    assert env['NAS_HOST']==port['host_ip']+':9121'
    assert env['EXTRA_ORIGINS']=='http://'+previous['environment']['NAS_HOST']
    assert config('fixtures/lampac.yml',TORRSERVER_URL='http://media.test:8090')['services']['lampa-vault']['environment']['TORRSERVER_URL']=='http://media.test:8090'
    assert env['REQUIRE_HISTORY']=='1' and env['PREVIEW']=='0'
    for k,v in previous['environment'].items():
        if k!='NAS_HOST':
            assert env[k]==v,k
    assert config('fixtures/lampac.yml',LAMPA_ZIDOO_HOST='')['services']['lampa-vault']['environment']['ZIDOO_HOST']==''
    volumes={v['target']:v for v in nas['volumes']}
    assert set(volumes)=={'/data/torrents/lampa','/state'}
    for v in previous['volumes']:
        if v['target']!='/legacy':
            assert volumes[v['target']]==v
    volume=current['volumes']['lampa_history_v2']
    assert volume['external'] and volume['name']==old['volumes']['lampa_history_v2']['name']
    rollback=config('fixtures/lampac-restore.yml')
    assert set(rollback['services'])=={'lampac','lampa-web'}
    restore=rollback['services']['lampa-web']
    assert restore['image']==previous['image'] and restore['ports']==previous['ports']
    assert restore['environment']==previous['environment']
    assert rollback['volumes']['lampa_history_v2']==volume
    assert rollback['services']['lampac']==services['lampac']
    assert rollback['volumes']['lampac_home']==current['volumes']['lampac_home']
    assert any(v['source']=='lampa_history_v2' and v['target']=='/state' for v in restore['volumes'])
    subprocess.run([sys.executable,'-B','-c',"""
import start,backend as b
assert not b.PREVIEW and not b.SOURCE and b.PASSWORD=='example'
assert b.WEB_HOST=='192.168.10.20:9121'
assert b.ORIGINS=={'http://192.168.10.20:9118','http://192.168.10.20:9121'}
conf=start.nginx_config()
assert 'sub_filter' not in conf and 'lampac:' not in conf
assert 'listen 9121;' in conf and 'proxy_pass http://127.0.0.1:8789' in conf
assert all(origin in conf for origin in b.ORIGINS)
assert 'allow 192.168.10.0/24;' in conf and 'allow 172.30.0.1;' in conf
js=b.plugin()
assert '"preview":false' in js and '"zidoo":true' in js and '"server":"http://192.168.10.20:9121"' in js
assert 'example' not in js and all(origin in js for origin in b.ORIGINS)
"""],check=True,env=env)
    print('PASS 9118 proxy, 9121 extension, one NAS service, preserved settings and existing volume')


def check_history():
    with tempfile.TemporaryDirectory() as folder:
        path=Path(folder)/'history-v2.sqlite3'
        snapshot=path.with_name('history-v2.before-beta.3.sqlite3')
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
    print('PASS beta.2 history, manual edits, seasons, backup, restart and missing-volume guard')


if __name__=='__main__':
    check_stack()
    check_history()

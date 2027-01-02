import settings
from contextlib import closing
import os, json, tempfile, subprocess, unittest, io
import hashlib
import shutil
from zipfile import ZipFile
from pathlib import Path
from types import SimpleNamespace
import backend as api
import downloads as b
import build
from unittest.mock import patch
from email.parser import BytesParser
from email.policy import default
from base64 import b64encode
h = 'ab'*20
uri = 'magnet:?xt=urn:btih:'+h+'&dn=Movie&tr=udp://tracker.test:123&ws=http://ignore.test'
def launch():
    args = ['docker','compose','--env-file',os.devnull,'-f','deploy/compose.yml','config','--format','json']
    env = dict(os.environ,NAS_IP='192.168.10.20',NAS_SUBNET='192.168.10.0/24',MEDIA_DIR='/media/lampa',
               LAMPA_URL='http://client.test',QBT_PASSWORD='test-only: #123!',QBT_USER='')
    for key in ('ALLOW_DOWNLOADS','NAS_PORT','NAS_GATEWAY','QBT_NETWORK','QBT_URL','LAMPA_SYNC','NAS_PREVIEW','TORRSERVER_URL'):
        env.pop(key,None)
    def config():
        return json.loads(subprocess.check_output(args,env=env))
    cfg=config()
    assert set(cfg['services'])=={'lampa-vault'}
    item=cfg['services']['lampa-vault']
    auth=item['environment']
    assert auth['QBT_USER']=='' and b.web_password(auth['QBT_PASSWORD'])==env['QBT_PASSWORD']
    assert auth['NAS_HOST']=='192.168.10.20:9121'
    assert auth['NAS_GATEWAY']=='' and auth['QBT_URL']=='http://qbittorrent:8080'
    assert auth['LAMPA_URL']==env['LAMPA_URL']
    assert auth['TORRSERVER_URL']==''
    assert auth['NAS_PREVIEW']==auth['ALLOW_DOWNLOADS']==''
    assert 'ZIDOO_HOST' not in auth and 'REQUIRE_HISTORY' not in auth
    assert cfg['networks']['downloads']['name']=='proxy'
    assert item['image']=='ghcr.io/alekshas/lampa-vault:'+b.VERSION
    assert item['read_only'] and 'user' not in item and 'USER 1000:1000' in (build.ROOT/'Dockerfile').read_text().splitlines()
    port,=item['ports']
    assert port['published']=='9121' and port['target']==9121
    mounts={v['target']:v for v in item['volumes']}
    assert mounts['/data/torrents/lampa']['read_only'] and mounts['/state']['source']=='history'
    env.update(QBT_USER='another-user',QBT_NETWORK='arrstack',QBT_URL='http://box:9122',LAMPA_SYNC='true',NAS_PORT='10009',NAS_PREVIEW='0',
               NAS_GATEWAY='172.30.0.1',TORRSERVER_URL='http://media.test:8090')
    alt=config()
    assert alt['networks']['downloads']['name']=='arrstack'
    full=alt['services']['lampa-vault']['environment']
    assert full['NAS_HOST']=='192.168.10.20:10009' and full['NAS_PREVIEW']=='0'
    assert full['NAS_GATEWAY']==env['NAS_GATEWAY']
    assert full['QBT_USER']=='another-user' and full['QBT_URL']==env['QBT_URL']
    assert full['LAMPA_SYNC']=='true' and auth['LAMPA_SYNC']=='false'
    assert full['TORRSERVER_URL']==env['TORRSERVER_URL']
    env.update(ALLOW_DOWNLOADS='true',NAS_PREVIEW='')
    assert config()['services']['lampa-vault']['environment']==dict(full,ALLOW_DOWNLOADS='true',NAS_PREVIEW='')
    del env['ALLOW_DOWNLOADS']
    env['NAS_PREVIEW']='0'
    for key in ('NAS_IP','NAS_SUBNET','MEDIA_DIR','LAMPA_URL','QBT_PASSWORD'):
        assert subprocess.run(args,env=dict(env,**{key:''}),capture_output=True).returncode!=0
    with tempfile.TemporaryDirectory() as work:
        with prepare_kit(Path(work),b.VERSION) as kit:
            args[args.index('-f')+1]=kit.extract('lampa-vault.yml',work)
        assert config()['services']['lampa-vault']==alt['services']['lampa-vault']
        for key in ('QBT_USER','QBT_NETWORK','QBT_URL','LAMPA_SYNC','NAS_PORT','NAS_PREVIEW','NAS_GATEWAY','TORRSERVER_URL','LAMPA_URL'):
            del env[key]
        service=config()['services']['lampa-vault']
        assert service['image']==item['image'] and service.get('pull_policy','missing')=='missing'
        assert service['environment']==dict(auth,LAMPA_URL='http://lampa.mx')
        for key in ('NAS_IP','NAS_SUBNET','MEDIA_DIR','QBT_PASSWORD'):
            assert subprocess.run(args,env=dict(env,**{key:''}),capture_output=True).returncode!=0
    subprocess.run(['node','--check','plugin.js'],check=True)
    subprocess.run(['node','test.js'],check=True)

def prepare_kit(root,version):
    for name in build.DEPLOY:
        (root/name).parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(name,root/name)
    (root/'tests/fixtures').mkdir(parents=True)
    shutil.copyfile('fixtures/lampac.yml',root/'tests/fixtures/lampac.yml')
    return ZipFile(build.prepare_release(version,root))

class ReleaseTest(unittest.TestCase):
    def test_local_docker_pulls_only_the_public_runtime(self):
        labels={'org.opencontainers.image.version':'1.2.3'}
        metadata=json.dumps([{'Config':{'Labels':labels}}])
        image=build.IMAGE+':1.2.3'
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ,GITHUB_ACTIONS='false'), \
                patch.object(build,'run',side_effect=['',metadata]) as run:
            root=Path(tmp)
            actual,app=build.test_image(Path.cwd(),root/'context','1.2.4','1.2.3')
            self.assertEqual([c.args for c in run.call_args_list],
                             [('docker','pull',image),('docker','image','inspect',image)])
            self.assertEqual(actual,image)
            self.assertEqual({p.name for p in app.iterdir()},set(build.APP_FILES))
            self.assertEqual((app/'plugin.js').read_bytes(),Path('plugin.js').read_bytes())
            self.assertFalse(any(p.stat().st_mode & 0o222 for p in app.iterdir()))

    def test_published_image_requires_the_tag_commit_and_no_overlay(self):
        for revision in ('other','tested'):
            labels={'org.opencontainers.image.version':b.VERSION,'org.opencontainers.image.revision':revision}
            metadata=json.dumps([{'Config':{'Labels':labels}}])
            with patch.object(build,'run',side_effect=['',metadata,'tested\n']) as run:
                if revision=='other':
                    self.assertRaises(SystemExit,build.test_image,Path('.'),Path('.'),b.VERSION,published=True)
                else:
                    self.assertEqual(build.test_image(Path('.'),Path('.'),b.VERSION,published=True),
                                     (build.IMAGE+':'+b.VERSION,None))
                run.assert_called_with('git','rev-parse','--verify','refs/tags/v'+b.VERSION+'^{commit}')

    def test_release_tag_and_changelog(self):
        build.check_tag(b.VERSION,'v'+b.VERSION)
        with self.assertRaises(SystemExit):
            build.check_tag(b.VERSION,'v0.0.0')
        with self.assertRaises(SystemExit):
            build.check_tag('0.0.0','v0.0.0')

    def test_context_is_runtime_only(self):
        with tempfile.TemporaryDirectory() as work:
            context=Path(work)/'context'
            build.stage(context)
            files={str(p.relative_to(context)) for p in context.rglob('*') if p.is_file()}
            ignore=(context/'.dockerignore').read_text().splitlines()
            self.assertEqual(ignore[0],'**')
            self.assertEqual(set(ignore[1:]),{'!'+name for name in files if name!='.dockerignore'})
            self.assertEqual({Path(p).parts[0] for p in files},
                             {'Dockerfile','.dockerignore','VERSION','client','server','container'})
            self.assertEqual({Path(p).name for p in build.RUNTIME},
                             {'VERSION','start.py','gateway.py','nginx.conf','home-proxy.conf','backend.py','downloads.py','archives.py','history.py','zidoo.py',
                              'infuse.py','media_duration.py','qbittorrent.py','settings.py','errors.py','profile-owner.js'})
            self.assertEqual((context/'Dockerfile').read_bytes(),(build.ROOT/'Dockerfile').read_bytes())
            with (context/'Dockerfile').open('a') as dockerfile:
                dockerfile.write('# '+'f'*40+'\n')
            with self.assertRaisesRegex(SystemExit,'Review private data'):
                build.stage(Path(work)/'scan',context)

    def test_build_rejects_symlinked_inputs(self):
        with tempfile.TemporaryDirectory() as work:
            root=Path(work)
            (root/'server').symlink_to(build.ROOT/'server',target_is_directory=True)
            (root/'VERSION').symlink_to(build.ROOT/'VERSION')
            for name in ('server/backend.py','VERSION'):
                self.assertRaisesRegex(SystemExit,'Invalid build input',build.source_file,root,name)

    def test_alpha_release(self):
        import re
        version='2.1.0-alpha.1'
        self.assertIsNotNone(re.fullmatch(build.VERSION_PATTERN,version))
        for invalid in ('2.1.0-alpha','2.1.0-alpha.latest','2.1.0-alpha.1-snapshot'):
            self.assertIsNone(re.fullmatch(build.VERSION_PATTERN,invalid))
        with tempfile.TemporaryDirectory() as work:
            root=Path(work)
            with prepare_kit(root,version) as kit:
                self.assertIn(build.IMAGE+':'+version,kit.read('lampa-vault.yml').decode())
            # The next release must also be able to replace an alpha tag.
            with ZipFile(build.prepare_release('2.1.0',root)) as kit:
                self.assertNotIn(version,kit.read('lampa-vault.yml').decode())

    def test_prepare_release(self):
        with tempfile.TemporaryDirectory() as work:
            root=Path(work)
            version='1.2.3-beta.123'
            with prepare_kit(root,version) as kit:
                self.assertEqual(set(kit.namelist()),{'START.txt','HELP.txt','portainer.env.example','lampa-vault.yml'})
                self.assertEqual(Path(kit.filename),root/'release'/f'lampa-vault-portainer-{version}.zip')
                template=(root/'deploy/compose.yml').read_text()
                self.assertIn(build.IMAGE+':'+version,template)
                self.assertIn(build.IMAGE+':'+version,(root/'tests/fixtures/lampac.yml').read_text())
                self.assertEqual(kit.read('lampa-vault.yml').decode(),
                                 template.replace('${LAMPA_URL:?Set LAMPA_URL}','${LAMPA_URL:-http://lampa.mx}'))
            (root/'deploy/portainer/portainer.env.example').write_text('QBT_PASSWORD=example\n')
            self.assertRaises(SystemExit,build.prepare_release,version,root)

    def test_compose_quoted_password(self):
        with tempfile.TemporaryDirectory() as work:
            env=Path(work)/'stack.env'
            env.write_text("QBT_PASSWORD='\"demo#it\\'s'\n")
            args=['docker','compose','--env-file',str(env),'-f','deploy/compose.yml','config','--format','json']
            settings=dict(os.environ,NAS_IP='192.168.10.20',NAS_SUBNET='192.168.10.0/24',MEDIA_DIR='/media/lampa',
                          LAMPA_URL='http://client.test')
            settings.pop('QBT_PASSWORD',None)
            svc=json.loads(subprocess.check_output(args,env=settings))['services']['lampa-vault']
            self.assertEqual(b.web_password(svc['environment']['QBT_PASSWORD']),'"demo#it\'s')

    token=(200,None,b'{"token":"test-only"}')
    missing=(404,None,b'{"errors":[{"code":"MANIFEST_UNKNOWN"}]}')
    index=b'{"manifests":[{"platform":{"os":"linux","architecture":"amd64"}},{"platform":{"os":"linux","architecture":"arm64"}}]}'
    digest='sha256:'+hashlib.sha256(index).hexdigest()

    def test_publication_requires_explicit_absence(self):
        for response in ((200,self.digest,self.index),(401,None,b''),(503,None,b''),(404,None,b'{}'),
                         (404,None,b'{"errors":[{"code":"NAME_UNKNOWN"}]}'),(404,None,b'<html>'),
                         (404,None,b'{"errors":[{"code":"MANIFEST_UNKNOWN"},{"code":"DENIED"}]}')):
            with self.subTest(response=response), patch.object(build,'ghcr',side_effect=[self.token,response]), \
                    patch.object(build,'run',return_value='revision') as run:
                with self.assertRaises(SystemExit):
                    build.publish(Path('.'),b.VERSION,'test')
                run.assert_called_once_with('git','-C','release-source','rev-parse','HEAD')
        with patch.object(build,'ghcr',return_value=self.missing):
            self.assertRaises(SystemExit,build.manifest,b.VERSION)
        with patch.object(build.http.client,'HTTPSConnection') as conn:
            conn.return_value.request.side_effect=TimeoutError()
            self.assertRaises(SystemExit,build.manifest,b.VERSION)

    def test_published_tag_is_checked(self):
        valid=(200,self.digest,self.index)
        partial=b'{"manifests":[{"platform":{"os":"linux","architecture":"arm64"}}]}'
        partial_digest='sha256:'+hashlib.sha256(partial).hexdigest()
        for actual,digest,error in ((self.missing,self.digest,'does not match'),
                                    ((200,'sha256:'+'1'*64,self.index),self.digest,'Invalid GHCR manifest'),
                                    (valid,'sha256:'+'2'*64,'does not match'),
                                    ((200,partial_digest,partial),partial_digest,'Incomplete image index'),
                                    (valid,self.digest,None)):
            with self.subTest(actual=actual,digest=digest),tempfile.TemporaryDirectory() as work:
                root=Path(work)
                (root/'metadata.json').write_text(json.dumps({'containerimage.digest':digest}))
                summary=root/'summary'
                with patch.object(build,'ghcr',side_effect=[self.token,self.missing,self.token,actual]) as registry, \
                        patch.object(build,'run',return_value='revision') as run, \
                        patch.dict(os.environ,GITHUB_STEP_SUMMARY=str(summary)),patch('builtins.print'):
                    if error:
                        self.assertRaisesRegex(SystemExit,error,build.publish,root/'context',b.VERSION,'test')
                        self.assertFalse(summary.exists())
                    else:
                        build.publish(root/'context',b.VERSION,'test')
                        self.assertIn(self.digest,summary.read_text())
                    self.assertIn('--push',run.call_args.args)
                    for request in registry.call_args_list[1::2]:
                        self.assertEqual(request.args[0],'/v2/alekshas/lampa-vault/manifests/'+b.VERSION)

class Test(unittest.TestCase):
    def setUp(self):
        standard=patch.multiple(b,PREVIEW=False,q=b.q,ACTIVE_TRACKER=None)
        standard.start()
        self.addCleanup(standard.stop)
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        b.ROOT=Path(tmp.name).resolve()
        b.DB=b.ROOT/'state'/'history.sqlite3'
        b.init_history()
        b.q=self.q
        b.counts_cache.clear()
        b.totals_cache.clear()
        b.selections.clear()
        b.pending_starts.clear()
        self.t={}
        self.calls=[]
        self.fs=[dict(index=i,priority=1,progress=0,name='Сезон 1/Серия #'+str(i)+'.mkv',size=6) for i in [0,2,3]]
    def q(self,method,fields=None,blob=None):
        self.calls.append((method,fields))
        if method=='categories':return {}
        if method=='properties?hash='+h:return getattr(self,'properties',dict(private=False))
        if method.startswith('info?'):return [self.t] if self.t else []
        if method=='add':
            self.t=dict(hash=Path(fields['savepath']).name,category=fields['category'],tags=fields['tags'],
                        save_path=fields['savepath'],state='stoppedDL' if fields['stopped']=='true' or fields['stopCondition']=='MetadataReceived' else 'downloading',
                        name='Сериал',size=18,progress=0,dlspeed=7)
            self.addargs=fields
        if method.startswith('files?'):return self.fs
        if method=='filePrio':
            for f in self.fs:
                if str(f['index']) in fields['id'].split('|'):f['priority']=fields['priority']
        if method=='delete':self.t={}
        if method=='stop':self.t['state']='stoppedUP'
        if method=='start': self.t['state']='downloading'
        if method=='removeTags':self.t['tags']=self.t['tags'].replace(fields['tags'],'')
    def test_binary_settings_reject_typos(self):
        for name,default in (('PREVIEW','1'),('REQUIRE_HISTORY','0')):
            with patch.dict(os.environ,clear=True):
                self.assertEqual(settings.binary_setting(name,default),default=='1')
                for value in ('0','1'):
                    os.environ[name]=value
                    self.assertEqual(settings.binary_setting(name,default),value=='1')
                for value in ('','0 ','true','yes','2','no'):
                    os.environ[name]=value
                    self.assertRaisesRegex(ValueError,name,settings.binary_setting,name,default)

    def test_lampa_address_and_sync(self):
        import runpy
        origin='http://client.test'
        def read(**options):
            with patch.dict(os.environ, options,clear=True):
                return runpy.run_path('settings.py')
        self.assertEqual(read(LAMPA_URL=origin,PREVIEW='0')['SYNC_ORIGIN'],'')
        self.assertEqual(read(LAMPA_URL=origin,LAMPA_SYNC='true')['SYNC_ORIGIN'],'')
        current=read(LAMPA_URL=origin,LAMPA_SYNC='true',PREVIEW='0')
        installed=read(EXTRA_ORIGINS=origin,LAMPA_SYNC_ORIGIN=origin,PREVIEW='0')
        self.assertEqual(current['SYNC_ORIGIN'],origin)
        for key in ('ORIGINS','SYNC_ORIGIN'):
            self.assertEqual(current[key],installed[key])
        for options in (dict(LAMPA_SYNC='true'),dict(LAMPA_URL='*'),dict(LAMPA_URL=origin,EXTRA_ORIGINS=origin),
                        dict(LAMPA_URL=origin,LAMPA_SYNC='yes'),dict(LAMPA_URL=origin+'/path'),
                        dict(LAMPA_URL=origin+',https://another.test'),
                        dict(EXTRA_ORIGINS=origin,LAMPA_SYNC_ORIGIN=origin,LAMPA_SYNC='false',PREVIEW='0')):
            with self.assertRaises(ValueError):
                read(**options)

    def test_simplified_home_and_legacy_settings(self):
        import runpy
        ip='192.168.10.20'
        page='http://'+ip+':9118'
        def read(**env):
            with patch.dict(os.environ,env,clear=True):
                return runpy.run_path('settings.py')
        previous=read(NAS_HOST=ip+':9121',HOME_PROXY='1',LAMPA_URL=page,PREVIEW='0',
                      REQUIRE_HISTORY='1',LAMPA_SYNC='true')
        legacy=read(NAS_HOST=ip+':9121',HOME_PROXY='1',EXTRA_ORIGINS=page,PREVIEW='0',
                    REQUIRE_HISTORY='1',LAMPA_SYNC_ORIGIN=page)
        home=dict(NAS_IP=ip,HOME_PROXY='true',REQUIRE_HISTORY='true',LAMPA_SYNC='true')
        current=read(**home,ALLOW_DOWNLOADS='true')
        for key in ('WEB_HOST','ORIGINS','LAMPA_ORIGIN','PREVIEW','SYNC_ORIGIN','REQUIRE_HISTORY'):
            self.assertEqual(current[key],previous[key])
            self.assertEqual(current[key],legacy[key])
        disabled=read(**home,ALLOW_DOWNLOADS='false')
        self.assertTrue(disabled['PREVIEW'])
        self.assertEqual(disabled['SYNC_ORIGIN'],page)
        self.assertEqual(read(**home,PREVIEW='1')['SYNC_ORIGIN'],'')
        self.assertEqual(read(**home,NAS_PREVIEW='1',ALLOW_DOWNLOADS='')['SYNC_ORIGIN'],'')
        self.assertFalse(read(NAS_PREVIEW='0',ALLOW_DOWNLOADS='')['PREVIEW'])
        self.assertTrue(read(ALLOW_DOWNLOADS='',NAS_PREVIEW='')['PREVIEW'])
        for options in (dict(NAS_HOST=ip+':9121'),dict(LAMPA_URL='http://other.test'),
                        dict(ALLOW_DOWNLOADS='yes'),dict(ALLOW_DOWNLOADS='false',NAS_PREVIEW='0'),
                        dict(REQUIRE_HISTORY='typo'),dict(NAS_PREVIEW='0',PREVIEW='0'),
                        dict(NAS_IP='localhost'),dict(HOME_PROXY='typo')):
            with self.subTest(options=options),self.assertRaises(ValueError):
                read(**{**home,**options})

    def test_history_revision_and_instance(self):
        self.zidoo_files()
        for rev in (0,1,2):
            if rev:
                b.dispatch('progress',dict(hash=h,id=2 if rev==1 else 0,rev=0,
                                           time=0,duration=0,percent=0,action='reset'))
            detail=b.dispatch('files',dict(hash=h))
            self.assertEqual(detail['historyRev'],rev)
            self.assertTrue(detail['instance'])
            for params in ({},dict(scope='ln-tv-123')):
                result=b.dispatch('list',params)
                self.assertEqual(result['instance'],detail['instance'])
                self.assertEqual(result['items'][0]['historyRev'],rev)
                if params:
                    self.assertNotIn('history',result['items'][0])
        self.assertEqual(b.dispatch('list',dict(scope=''))['instance'],detail['instance'])

    def test_list_does_not_mix_snapshots(self):
        b.add(dict(uri=uri,key='ln-tv-123'))
        metadata=b.library_metadata
        def read(keys):
            self.assertFalse(b.LOCK.locked())
            data=metadata(keys)
            if self.t:
                with b.LOCK:
                    token=b.dispatch('review',dict(key='ln-tv-123',hashes=[h]))['token']
                    b.dispatch('delete',dict(token=token,confirm=True))
            return data
        with patch.object(b,'library_metadata',read):
            self.assertEqual(b.dispatch('list',{})['items'],[])
        self.assertNotIn(h,b.counts_cache)

    def test_progress_transient_and_stale_status(self):
        self.zidoo_files()
        def status(point):
            raw=json.dumps(point).encode()
            headers=BytesParser().parsebytes((
                f'Origin: {b.LAMPA_ORIGIN}\r\nHost: {b.WEB_HOST}\r\nContent-Length: {len(raw)}\r\n'
                'X-Lampa-Vault: 1\r\nContent-Type: application/json\r\n\r\n').encode())
            codes=[]
            handler=SimpleNamespace(path='/_nas/progress',command='POST',headers=headers,rfile=io.BytesIO(raw),
                                    reply=lambda data,code=200:codes.append(code))
            handler.serve=lambda:api.Handler.serve(handler)
            api.Handler.do_POST(handler)
            return codes[0]
        point=self.player_return(720)
        for code in (401,403,429,500,502,503):
            client=b.Client("fixture", b.PASSWORD, b.PREVIEW)
            client.auth=True
            error=b.urllib.error.HTTPError('http://example.test',code,'test',None,None)
            with patch.object(b,'q',client.call),patch.object(client,'request',side_effect=error):
                self.assertEqual(status(point),503)
                if code in (401,403):
                    self.assertFalse(client.auth)
        with patch.object(b,'PASSWORD','fixture'):
            client=b.Client("fixture", b.PASSWORD, b.PREVIEW)
            with patch.object(b,'q',client.call),patch.object(client,'request',side_effect=TimeoutError) as login:
                self.assertEqual(status(point),503)
                self.assertEqual(status(point),503)
                self.assertEqual(login.call_count,1)
        self.assertEqual(status(dict(point,time=-1)),400)
        self.assertEqual(status(dict(hash=h,id=0,action='reset',time=0,duration=0,percent=0,rev=0)),200)
        self.assertEqual(status(point),409)
        self.assertEqual(b.history(h)['0']['time'],0)

    def test_pending_series_and_excluded_files(self):
        b.dispatch('add',dict(uri=uri,key='ln-tv-123',pick=False))
        self.calls.clear()
        self.fs[1]['priority']=0
        self.fs.append(dict(index=10,priority=0,name='sub.srt',size=11,progress=0))
        self.t.update(eta=731,num_seeds=1,num_leechs=4,availability=.73)
        item=b.dispatch('list',{})['items'][0]
        self.assertEqual((item['ready'],item['total']),(0,2))
        self.assertEqual([f['id'] for f in item['tracks']],[0,3])
        self.assertEqual(item['extras'],[dict(id=2,name=self.fs[1]['name'])])
        self.assertNotIn('eta',item)
        self.assertNotIn('extras',b.dispatch('list',dict(scope='ln-tv-123'))['items'][0])
        self.assertFalse(any(c in ('filePrio','start') for c,_ in self.calls))

    def test_stale_seed_selected_size_in_all_views(self):
        b.add(dict(uri=uri,key='ln-tv-123'))
        self.t.update(state='queuedUP',size=6,progress=1,amount_left=0,dlspeed=0)
        self.fs[0]['progress']=1
        self.fs[1]['progress']=.5
        self.fs[2]['priority']=0
        self.fs.append(dict(index=4,priority=1,name='sub.srt',size=2,progress=0))
        cold=b.dispatch('list',dict(scope=''))
        self.assertEqual(cold['pendingBytes'],5)
        for d in ({},dict(scope='ln-tv-123')):
            result=b.dispatch('list',d)
            row,=result['items']
            self.assertEqual(result['pendingBytes'],5)
            self.assertEqual((row['size'],row['left'],row['selectionStuck']),(14,5,True))
            self.assertAlmostEqual(row['progress'],9/14)
        self.calls.clear()
        self.assertEqual(b.dispatch('list',dict(scope=''))['pendingBytes'],5)
        self.assertEqual(len(self.calls),1)
        detail=b.dispatch('files',dict(hash=h))
        self.assertEqual((detail['left'],detail['size']),(5,14))
        self.t.update(state='downloading',size=14,progress=.75,amount_left=3)
        self.assertEqual(b.dispatch('list',dict(scope=''))['pendingBytes'],3)
        self.t.update(state='stoppedDL')
        self.assertEqual(b.dispatch('list',{})['pendingBytes'],0)
        self.t.update(state='uploading',progress=1,amount_left=0)
        for f in self.fs:
            if f['priority']:f['progress']=1
        done=b.dispatch('list',{})
        self.assertNotIn('selectionStuck',done['items'][0])
        self.assertEqual(done['pendingBytes'],0)

    def test_webui_selection_invalidates_library_without_state_change(self):
        self.stale_seed()
        self.assertEqual(b.dispatch('list',{})['pendingBytes'],0)
        self.fs[1]['priority']=1
        self.assertTrue(b.dispatch('files',dict(hash=h))['selectionStuck'])
        self.assertEqual(b.dispatch('list',{})['pendingBytes'],6)
        self.fs[1]['priority']=0
        self.assertNotIn('selectionStuck',b.dispatch('files',dict(hash=h)))
        self.assertEqual(b.dispatch('list',{})['pendingBytes'],0)

    def test_empty_metadata_cancellation(self):
        b.add(dict(uri=uri,key='ln-movie-123'))
        self.t.update(state='metaDL',size=0,num_seeds=0,num_leechs=0,added_on=123)
        args=dict(hash=h,key='ln-movie-123',addedOn=123,confirm=True)
        self.assertTrue(b.dispatch('list',{})['items'][0]['noPeers'])
        # A non-empty manifest, stale dialog, changed owner or in-flight bytes must stop us.
        self.assertRaises(b.Issue,b.dispatch,'cancel',args)
        self.fs=[]
        for change in (dict(addedOn=120), dict(confirm=False), dict(key='ln-tv-123')):
            self.assertRaises(b.Issue,b.dispatch,'cancel',dict(args,**change))
        for change in (dict(size=50),dict(downloaded=1),dict(completed=5),dict(state='downloading'),
                       dict(tags=b.TAG+',ln-movie-123,'+b.PICK), dict(category='foreign')):
            with patch.dict(self.t,change):
                self.assertRaises(b.Issue,b.dispatch,'cancel',args)
        def advance(route,*args):
            if route.startswith('files?'):self.t['state']='downloading'
            return self.q(route,*args)
        with patch.object(b,'q',advance):
            self.assertRaises(b.Issue,b.dispatch,'cancel',args)
        self.assertFalse(any(k=='delete' for k,_ in self.calls))
        self.t['state']='forcedMetaDL'
        self.assertTrue(b.dispatch('cancel',args)['ok'])
        self.assertEqual([d for k,d in self.calls if k=='delete'],[dict(hashes=h,deleteFiles='false')])

    def test_stream_partial_movie(self):
        b.add(dict(uri=uri,key='ln-movie-123'))
        self.t.update(magnet_uri=uri)
        f=b.dispatch('files',dict(hash=h))['files'][0]
        self.assertTrue(f['online'])
        args=dict(hash=h,key='ln-movie-123',session=2,name=f['name'],id=f['id'],size=f['size'])
        self.assertTrue(b.dispatch('online',args)['proof'])
        self.properties=dict(private=True)
        self.assertRaises(b.Issue,b.dispatch,'online',args)

    def test_release_diagnostics(self):
        b.dispatch('add',dict(uri=uri,key='ln-tv-123',pick=False))
        def live(**values):
            self.t.update(**values)
            return b.dispatch('files',dict(hash=h,live=True))
        first=live(eta=731,num_seeds=1,num_leechs=4,availability=.73)
        self.assertEqual(first['eta'],731)
        self.assertTrue(first['incomplete'])
        self.assertNotIn('noPeers',first)
        stalled=live(state='stalledDL',eta=8640000,availability=-1,num_seeds=0,num_leechs=0)
        self.assertTrue(stalled['noPeers'])
        for field in ('eta','incomplete','num_seeds','num_leechs','availability'):
            self.assertNotIn(field,stalled)
        for wrong in (None,False,0,-1,'41',99999999):
            row=live(eta=wrong,num_leechs=None,availability=1)
            self.assertFalse({'eta','incomplete','noPeers'} & row.keys())

    def test_single_movie_with_optional_files(self):
        b.dispatch('add',dict(uri=uri,key='ln-movie-123',pick=False))
        for f in self.fs[1:]:
            f['priority']=0
        data=b.with_counts(self.t)
        self.assertEqual(data['total'],1)
        self.assertTrue(data['moreVideos'])
        self.fs[1]['name']='poster.jpg'
        self.fs[2]['name']='subtitles.srt'
        b.counts_cache.clear()
        self.assertFalse(b.with_counts(self.t).get('moreVideos'))

    def test_scoped_updates_and_resume(self):
        b.dispatch('add',dict(uri=uri,key='ln-tv-123',pick=False))
        self.t.update(state='error',error='/private/path: No space left on device')
        self.calls.clear()
        info=b.dispatch('list',dict(scope='ln-tv-123'))
        self.assertEqual(info['items'][0]['failure'],'space')
        self.assertNotIn('/private/path',str(info))
        self.assertEqual(len(self.calls),1)
        self.assertEqual(b.dispatch('list',dict(scope='ln-tv-456'))['items'],[])
        def resume():
            return b.dispatch('resume',dict(hash=h))
        with patch.object(b,'disk_free',return_value=0):
            self.assertRaises(b.Issue,resume)
        for state in ('missingFiles','stoppedDL','downloading','moving'):
            self.t['state']=state
            self.assertRaises(b.Issue,resume)
        self.t.update(state='error')
        for overrides in (dict(category='other'),dict(tags=b.TAG+','+b.PICK)):
            with patch.dict(self.t,overrides):
                self.assertRaises(b.Issue,resume)
        self.assertRaises(b.Issue,b.dispatch,'resume',dict(hash='all'))
        self.assertTrue(resume()['ok'])
        self.assertRaises(b.Issue,resume)
        self.assertEqual([(k,v) for k,v in self.calls if v],[('start',dict(hashes=h))])

    def test_season(self):
        b.dispatch('add',dict(uri=uri,key='ln-tv-123',pick=False))
        def set_number(n):
            return b.dispatch('season',dict(hash=h,season=n))
        for bad in (None, True, 1.5, '2', -2, 1000):
            with self.assertRaises(b.Issue):
                set_number(bad)
        for n in (0, 3, 10, -1):
            set_number(n)
            b.init_history()
            for item in (b.dispatch('files',dict(hash=h)), b.with_counts(self.t)):
                self.assertEqual(item['season'], n if n>=0 else None)
                self.assertEqual(item['history'],{})
        self.t['tags']=self.t['tags'].replace('ln-tv-123','ln-movie-123')
        with self.assertRaises(b.Issue):
            set_number(2)
    def test_first_selection_and_resume_include_queue(self):
        token=b.add(dict(uri=uri,pick=True))['selection']
        row=dict(self.t,hash='e'*40,save_path=str(b.ROOT/('e'*40)),state='queuedDL',tags=b.TAG,size=10)
        def queue(route,*args):
            if route=='info?category=lampa':
                return [self.t,row]
            return self.q(route,*args)
        with patch.object(b,'disk_free',return_value=14),patch.object(b,'q',queue):
            self.assertRaisesRegex(b.Issue,'2 Б',b.dispatch,'choose',dict(hash=h,selection=token,ids=[2]))
            self.assertFalse(any(k in ('filePrio','start','removeTags') for k,v in self.calls))
            self.assertEqual([f['priority'] for f in self.fs],[1,1,1])
            self.t.update(tags=b.TAG,state='error')
            self.assertRaisesRegex(b.Issue,'14 Б',b.dispatch,'resume',dict(hash=h))
            self.assertFalse(any(k=='start' for k,v in self.calls))

    @patch('downloads.time.sleep')
    def test_confirm_before_start_and_pending_retry(self,sleep):
        token=b.add(dict(uri=uri,pick=True,key='ln-tv-23'))['selection']
        payload=dict(hash=h,ids=[2],selection=token)
        def refuse_untag(route,*args):
            if route!='removeTags':
                return self.q(route,*args)
        with patch.object(b,'q',refuse_untag):
            self.assertRaises(b.Issue,b.dispatch,'choose',payload)
        self.assertFalse(any(k=='start' for k,v in self.calls))
        def refuse_start(route,*args):
            if route=='start':
                self.assertNotIn(b.PICK,b.flags(self.t))
                routes=[k for k,v in self.calls]
                self.assertIn('info?hashes='+h,routes[routes.index('removeTags')+1:])
                raise b.Unavailable('offline')
            return self.q(route,*args)
        with patch.object(b,'q',refuse_start):
            self.assertTrue(b.dispatch('choose',payload)['startPending'])
        self.assertFalse(b.selections)
        self.assertTrue(b.dispatch('list',{})['items'][0]['startPending'])
        self.assertTrue(b.dispatch('files',dict(hash=h))['startPending'])
        self.assertRaises(b.Issue,b.dispatch,'discard',dict(payload,confirm=True))
        retry=dict(hash=h,retryStart=True)
        with patch.object(b,'disk_free',return_value=5):
            self.assertRaises(b.Issue,b.dispatch,'resume',retry)
        with patch.dict(self.fs[0],priority=1):
            self.assertRaises(b.Issue,b.dispatch,'resume',retry)
        with patch.dict(self.t,state='checkingResumeData'):
            self.assertNotIn('startPending',b.dispatch('list',{})['items'][0])
        with patch.object(b,'check_space',side_effect=lambda *_:self.fs[0].update(priority=1)):
            self.assertRaises(b.Issue,b.dispatch,'resume',retry)
        self.fs[0]['priority']=0
        self.assertEqual(b.dispatch('resume',retry)['state'],'downloading')
        self.t['state']='stoppedDL'
        self.assertNotIn('startPending',b.dispatch('list',{})['items'][0])
        self.assertRaises(b.Issue,b.dispatch,'resume',retry)
        self.assertEqual([k for k,v in self.calls if k in ('start','delete')],['start'])

    def test_untag_reply_lost_recovers_only_after_recheck(self):
        token=b.add(dict(uri=uri,pick=True))['selection']
        def lost_reply(route,*args):
            result=self.q(route,*args)
            if route=='removeTags':
                raise b.Unavailable('offline')
            if route=='start':
                self.assertNotIn(b.PICK,b.flags(self.t))
            return result
        with patch.object(b,'q',lost_reply):
            result=b.dispatch('choose',dict(hash=h,ids=[2],selection=token))
        self.assertEqual(result['state'],'downloading')
        self.assertFalse(b.pending_starts)
        self.assertEqual(sum(k=='start' for k,v in self.calls),1)

    def test_mixed_draft_visible_but_never_deleted(self):
        token=b.add(dict(uri=uri,pick=True,key='ln-tv-23'))['selection']
        self.t.update(state='queuedDL')
        self.assertRaises(b.Issue,b.dispatch,'discard',dict(hash=h,selection=token,confirm=True))
        self.t.update(state='downloading',progress=.5)
        with patch.object(b.time,'monotonic',return_value=b.time.monotonic()+7201):
            b.expire_selections()
        self.assertFalse(b.selections)
        for params in ({},dict(scope='ln-tv-23')):
            result=b.dispatch('list',params)
            row,=result['items']
            self.assertTrue(row['recoveryRequired'])
            self.assertFalse(row['pick'])
            self.assertEqual(result['pendingBytes'],9)
        self.assertEqual(b.dispatch('files',dict(hash=h))['files'],[])
        self.assertRaises(b.Issue,b.dispatch,'review',dict(hashes=[h],key='ln-tv-23'))
        self.assertRaises(b.Issue,b.dispatch,'discard',dict(hash=h,selection=token,confirm=True))
        self.assertRaises(b.Issue,b.add,dict(uri=uri,pick=True))
        self.assertFalse(any(k=='delete' for k,v in self.calls))
        self.t.update(state='stoppedDL',progress=0)
        self.assertTrue(b.dispatch('list',{})['items'][0]['reopenSelection'])
        self.assertNotEqual(b.add(dict(uri=uri,pick=True))['selection'],token)

    def test_transient_picker(self):
        def start():
            return b.add(dict(uri=uri,key='ln-tv-23',pick=True))['selection']
        first=start()
        self.assertEqual(b.dispatch('list',{'scope':'ln-tv-23'})['items'],[])
        self.assertFalse(b.dispatch('list',dict(scope='',hash=h))['existing'])
        second=start()
        self.assertNotEqual(first,second)
        for route in ['discard','choose']:
            self.assertRaises(b.Issue,b.dispatch,route,dict(hash=h,ids=[2],confirm=True,selection=first))
        b.dispatch('choose',dict(hash=h,ids=[2],selection=second))
        self.assertRaises(b.Issue,b.dispatch,'discard',dict(hash=h,confirm=True,selection=second))
        self.assertFalse(b.selections)
        self.assertEqual(len(b.dispatch('list',{})['items']),1)
        self.assertFalse(any(k=='delete' for k,v in self.calls))

    def test_abandoned_picker(self):
        b.add(dict(uri=uri,pick=True))
        b.expire_selections()
        self.assertTrue(self.t)
        with patch.object(b.time,'monotonic',return_value=b.time.monotonic()+7201):
            b.expire_selections()
        self.assertFalse(self.t)
        self.assertFalse(b.selections)
        self.assertEqual([v for k,v in self.calls if k=='delete'],[dict(hashes=h,deleteFiles='false')])

    def test_wait_for_metadata(self):
        first=b.add(dict(uri=uri,key='ln-tv-23',pick=True))
        token=b.add(dict(uri=uri,key='ln-tv-23',pick=True))['selection']
        self.assertRaises(b.Issue,b.dispatch,'files',first)
        query=dict(hash=h,selection=token)
        self.calls.clear()
        for state in ('queuedDL','metaDL','forcedMetaDL','checkingResumeData','allocating','error'):
            self.t.update(state=state,size=0)
            result=b.dispatch('files',query)
            self.assertEqual((result['state'],result['files']),(state,[]))
        self.assertTrue(all(k.startswith('info?') for k,v in self.calls))
        self.t['state']='stoppedDL'
        ready=b.dispatch('files',query)
        self.assertEqual(ready['fileCount'],3)
        self.assertEqual([f['id'] for f in ready['files']],[0,2,3])
        self.fs[0]['name']='readme.txt'
        self.fs=self.fs[:1]
        self.assertRaises(b.Issue,b.dispatch,'files',query)
        empty=b.dispatch('files',b.add(dict(uri=uri,pick=True)))
        self.assertEqual((empty['fileCount'],empty['files']),(1,[]))

    def test_cancel_waiting_picker(self):
        for state in ('queuedDL','metaDL','forcedMetaDL','error'):
            token=b.add(dict(uri=uri,pick=True))['selection']
            self.t.update(state=state,size=0)
            query=dict(hash=h,selection=token,confirm=True)
            with patch.dict(self.t,dict(completed=1)):
                self.assertRaises(b.Issue,b.dispatch,'discard',query)
            self.assertTrue(b.dispatch('discard',query)['ok'])
            self.assertFalse(self.t)
        self.assertEqual([v for k,v in self.calls if k=='delete'],[dict(hashes=h,deleteFiles='false')]*4)

    def test_discard(self):
        token=b.add(dict(uri=uri,pick=True))['selection']
        self.assertRaises(b.Issue,b.dispatch,'discard',dict(hash=h))
        for change in [dict(state='downloading'),dict(progress=.1),dict(completed=1),
                       dict(category='sonarr'),dict(tags=b.TAG),dict(save_path='/data/other')]:
            with patch.dict(self.t,change):
                self.assertRaises(b.Issue,b.dispatch,'discard',dict(hash=h,confirm=True,selection=token))
        with patch.dict(self.fs[0],dict(progress=.2)):
            self.assertRaises(b.Issue,b.dispatch,'discard',dict(hash=h,confirm=True,selection=token))
        self.assertEqual(b.dispatch('discard',dict(hash=h,confirm=True,selection=token)),{'ok':True})
        self.assertEqual([x for k,x in self.calls if k=='delete'],[dict(hashes=h,deleteFiles='false')])
    def test_delete_approval(self):
        key='ln-movie-123'
        b.add(dict(uri=uri,key=key))
        self.t['added_on']=43
        payload=dict(key=key,hashes=[h])
        for bad in [dict(key='ln-tv-123'),dict(hashes=['all']),dict(hashes=[]),dict(hashes=[h,h])]:
            self.assertRaises(b.Issue,b.dispatch,'review',dict(payload,**bad))
        with patch.dict(self.fs[0],{'name':'../movie.mp4'}):
            self.assertRaises(b.Issue,b.dispatch,'review',payload)
        for changes in [dict(tags=b.TAG),dict(added_on=44),dict(save_path='/data/other'),dict(category='radarr')]:
            info=b.dispatch('review',payload)
            with patch.dict(self.t,changes):
                self.assertRaises(b.Issue,b.dispatch,'delete',dict(token=info['token'],confirm=True))
        info=b.dispatch('review',payload)
        token=info['token']
        self.assertRaises(b.Issue,b.dispatch,'delete',dict(token=token))
        self.assertFalse(any(k=='delete' for k,v in self.calls))
        self.assertTrue(b.dispatch('delete',dict(token=token,confirm=True))['ok'])
        self.assertEqual([x for k,x in self.calls if k=='delete'],[dict(hashes=h,deleteFiles='true')])
        self.assertRaises(b.Issue,b.dispatch,'delete',dict(token=token,confirm=True))
    def test_delete_scope(self):
        key='ln-tv-123'
        b.add(dict(uri=uri,key=key))
        self.fs[0]['name']='S04E01.mkv'
        self.fs[1]['name']='S05E01.mkv'
        self.fs[2].update(name='S05E01.srt',priority=0)
        payload=dict(key=key,hashes=[h])
        self.assertRaises(b.Issue,b.dispatch,'review',dict(key=key,hashes=[h,'ef'*20]))
        info=b.dispatch('review',payload)
        self.assertEqual([x['name'] for x in info['files']],['S04E01.mkv','S05E01.mkv','S05E01.srt'])
        self.assertEqual(info['size'],0)
        self.assertEqual(info['files'][-1]['priority'],0)
        with patch.dict(self.fs[2],progress=.5):
            for scope in (None,'card'):
                self.assertEqual(b.dispatch('review',dict(payload,scope=scope))['size'],3)
        for changes in [dict(name='extra.mkv'),dict(priority=0),dict(size=7),dict(index=1)]:
            info=b.dispatch('review',payload)
            with patch.dict(self.fs[1],changes):
                self.assertRaises(b.Issue,b.dispatch,'delete',dict(token=info['token'],confirm=True))
        self.assertFalse(any(k=='delete' for k,v in self.calls))
        info=b.dispatch('review',payload)
        self.fs[0]['progress']=.5
        self.assertTrue(b.dispatch('delete',dict(token=info['token'],confirm=True))['ok'])
        self.assertEqual([v for k,v in self.calls if k=='delete'],[dict(hashes=h,deleteFiles='true')])
    def test_card_delete(self):
        key='ln-tv-123'
        b.add(dict(uri=uri,key=key))
        def clone(digit, **kw):
            code=digit*40
            return dict(self.t,hash=code,save_path=str(b.ROOT/code),**kw)
        draft=clone('d')
        pending=clone('c',tags=self.t['tags']+','+b.PICK)
        other=clone('e',tags=self.t['tags'].replace(key,'ln-tv-124'))
        rows=[draft,other,self.t,pending]
        deleted=[]
        manifest=[dict(f) for f in self.fs]
        manifest[0].update(priority=0,progress=.5)
        def client(route,fields=None):
            if route=='info?category=lampa':return rows
            if route=='files?hash='+draft['hash']:return manifest
            if route=='delete':
                deleted.append(fields)
                rows[:]=[other,pending]
                return
            return self.q(route,fields)
        b.q=client
        payload=dict(scope='card',key=key,hashes=[h,draft['hash']])
        def review():return b.dispatch('review',payload)
        def confirm(info):return b.dispatch('delete',dict(token=info['token'],confirm=True))
        for hashes in ([],[h],[h,h],[h,'all'],[h,other['hash']],[h,draft['hash'],other['hash']]):
            self.assertRaises(b.Issue,b.dispatch,'review',dict(payload,hashes=hashes))
        info=review()
        self.assertEqual((info['count'],info['fileCount'],info['size']),(2,6,3))
        self.assertFalse(any(t['pick'] for t in info['tasks']))
        rows.append(clone('f'))
        self.assertRaises(b.Issue,confirm,info)
        rows.pop()
        for obj,changes in [(draft,dict(tags=self.t['tags']+','+b.PICK)),(draft,dict(category='other')),
                            (draft,dict(save_path=str(b.ROOT))),(draft,dict(state='moving')),
                            (manifest[0],dict(priority=1)),(manifest[1],dict(name='../x')),
                            (manifest[1],dict(name='new.mkv'))]:
            info=review()
            with patch.dict(obj,changes):
                self.assertRaises(b.Issue,confirm,info)
            self.assertRaises(b.Issue,confirm,info)
        info=review()
        with patch.object(b.time,'monotonic',return_value=b.time.monotonic()+121):
            self.assertRaises(b.Issue,confirm,info)
        info=review()
        self.assertFalse(deleted)
        self.assertFalse(any(k=='delete' for k,v in self.calls))
        rows.reverse()
        self.fs[0]['progress']=1
        self.assertTrue(confirm(info)['ok'])
        self.assertRaises(b.Issue,confirm,info)
        self.assertEqual(deleted,[dict(hashes=h+'|'+draft['hash'],deleteFiles='true')])
        self.assertEqual(rows,[other,pending])
    def test_playback_diagnostics(self):
        from contextlib import redirect_stdout
        event=dict(event='launch',session=643,episode=10,file=9,count=11,tracked=11,listener=True,updates=0)
        log=io.StringIO()
        with redirect_stdout(log):
            for name in ('launch','visible','empty'):
                self.assertTrue(b.dispatch('playback',dict(event,event=name,url='PRIVATE',title='PRIVATE'))['ok'])
            for bad in [dict(session='no'),dict(episode='bad'),dict(file=-1),dict(count=0),dict(event='bad'),dict(listener=1)]:
                self.assertRaises(b.Issue,b.dispatch,'playback',dict(event,**bad))
        self.assertIn('NAS playback launch session=643 episode=10',log.getvalue())
        self.assertNotIn('PRIVATE',log.getvalue())
        self.assertFalse(self.calls)
        self.assertFalse(b.history(h))
    def zidoo_files(self):
        b.add(dict(uri=uri,key='ln-tv-123'))
        for f in self.fs:
            f['progress']=1
            file=b.ROOT/h/f['name']
            file.parent.mkdir(parents=True,exist_ok=True)
            file.write_bytes(b'123456')
        return {f['id']:f['url'] for f in b.dispatch('files',dict(hash=h))['files']}

    def point(self,url,**kw):
        video=dict(status=1,currentPosition=463547,duration=1370154,path=url)
        return dict(status=200,video=dict(video,**kw))

    def samples(self, path, final=463547):
        return [self.point(path,currentPosition=final-offset*1000) for offset in (30,20,10,0)]

    def watched(self, track, path, final=463547):
        with patch('zidoo.monotonic',side_effect=[0,10,20,30]):
            for sample in self.samples(path,final):
                result=track.observe(sample)
        return result

    def smb_fixture(self):
        setup=patch.multiple(b,ZIDOO_STATE='idle',ZIDOO_HOST='10.1.1.20',
                             ZIDOO_SMB_ROOT='/mnt/smb/nas#share/torrents/lampa')
        setup.start()
        self.addCleanup(setup.stop)
        paths=self.zidoo_files()
        return paths, [b.ZIDOO_SMB_ROOT+'/'+h+'/'+f['name'] for f in self.fs]

    def test_smb_pending_blocks_confirmed_delete(self):
        paths,_=self.smb_fixture()
        payload=dict(key='ln-tv-123',hashes=[h])
        token=b.dispatch('review',payload)['token']
        def opening(*args):
            self.assertFalse(b.LOCK.locked())
            with b.LOCK:
                self.assertRaisesRegex(b.Issue,'Zidoo',b.dispatch,'delete',dict(token=token,confirm=True))
                self.assertRaisesRegex(b.Issue,'Zidoo',b.dispatch,'review',payload)
            raise TimeoutError()
        with patch.object(b,'zidoo_request',opening):
            self.assertRaises(b.Issue,b.zidoo_open,dict(url=paths[0]))
        self.assertNotIn(token,b.reviews)
        self.assertIn('token',b.dispatch('review',payload))
        self.assertFalse(any(k=='delete' for k,v in self.calls))

    def test_http_wake_after_outage(self):
        paths=self.zidoo_files()
        host='10.1.1.20'
        def serve(method='GET',address=host):
            handler=SimpleNamespace(path=paths[0],command=method,headers={'X-Real-IP':address},
                                    send_response=lambda *a:None,send_header=lambda *a:None,end_headers=lambda:None)
            api.Handler.serve(handler)
        with patch.multiple(b,ZIDOO_HOST=host,ZIDOO_STATE='unavailable',ZIDOO_SMB_ROOT='',ZIDOO_NEXT_WAKE=0), \
                patch.object(b,'ZIDOO_WAKE') as wake,patch.object(b.time,'monotonic',return_value=120) as now:
            serve('HEAD')
            serve(address='10.1.1.21')
            with patch.object(b,'stream',side_effect=b.Issue):
                self.assertRaises(b.Issue,serve)
            wake.set.assert_not_called()
            serve()
            serve()
            wake.set.assert_called_once_with()
            now.return_value=241
            serve()
            self.assertEqual(wake.set.call_count,2)

    def test_smb_route_and_detection(self):
        paths,_=self.smb_fixture()
        def post(route,body,ip,origin=b.LAMPA_ORIGIN):
            raw=json.dumps(body).encode()
            headers=BytesParser().parsebytes((
                f'Origin: {origin}\r\nHost: {b.WEB_HOST}\r\nContent-Length: {len(raw)}\r\n'
                f'X-Real-IP: {ip}\r\nX-Lampa-Vault: 1\r\nContent-Type: application/json\r\n\r\n').encode())
            return api.Handler.serve(SimpleNamespace(path='/_nas/'+route,command='POST',headers=headers,
                                   rfile=io.BytesIO(raw),reply=lambda d:d))
        self.assertTrue(post('files',dict(hash=h),b.ZIDOO_HOST)['zidoo'])
        self.assertFalse(post('files',dict(hash=h),'10.1.1.21')['zidoo'])
        with patch.object(b,'zidoo_open',return_value=dict(ok=True)) as launch:
            data=dict(url=paths[0])
            self.assertRaises(b.Issue,post,'zidoo',data,b.ZIDOO_HOST,'http://other')
            launch.assert_not_called()
            self.assertTrue(post('zidoo',data,b.ZIDOO_HOST)['ok'])
            launch.assert_called_once_with(data)

    def test_smb_progress_auto_next_and_conflict(self):
        _, (a,c,d)=self.smb_fixture()
        track=b.new_tracker()
        self.assertEqual(self.watched(track,a,1362000),'tracking')
        self.assertEqual(track.observe(self.point(c,status=0,duration=0,currentPosition=0)),'waiting')
        self.assertEqual(self.watched(track,c,323000),'tracking')
        hist=b.history(h)
        self.assertGreaterEqual(hist['0']['percent'],90)
        self.assertEqual(hist['2']['time'],323)
        b.progress(self.t,dict(id=2,rev=hist['2']['rev'],time=555,duration=1370,percent=0,action='save'))
        self.assertEqual(track.observe(self.point(c)),'conflict')
        self.assertEqual(b.history(h)['2']['time'],555)
        self.assertEqual(self.watched(track,d),'tracking')

    def test_preview_samples_skip_seeks_and_do_not_leak_to_next_file(self):
        http,(smb,_,_) = self.smb_fixture()
        for path in (smb,http[0]):
            track = b.new_tracker()
            old = b.history(h).get('0',{})
            first = b.dispatch('progress',self.player_return(891,old.get('rev',0)))
            with patch('zidoo.monotonic',side_effect=[0,5,6,11,12,17]):
                for n in (0,5,1560,1565,2400,2405):
                    track.observe(self.point(path,duration=3600000,currentPosition=n*1000))
            track.observe(dict(status=806))
            self.assertEqual(b.history(h)['0'],first)
            with patch('zidoo.monotonic',side_effect=[0,10,20,25,30,40,50,59]):
                for n in (0,10,20,25):
                    track.observe(self.point(path,currentPosition=n*1000))
                for n in (0,10,20,29):
                    track.observe(self.point(http[2],currentPosition=n*1000))
            track.observe(dict(status=806))
            self.assertEqual(b.history(h),{'0':first})

    def test_smb_counts_only_playing_intervals_across_pause_and_buffering(self):
        _,(path,_,_) = self.smb_fixture()
        track = b.new_tracker()
        with patch('zidoo.monotonic') as clock:
            def sample(now,position,playing=1):
                clock.return_value=now
                track.observe(self.point(path,currentPosition=position*1000,status=playing))
            sample(0,0)
            sample(5,5)
            sample(6,905)          # Seek.
            sample(11,910,0)       # Paused after 10 s of actual playback.
            sample(61,910,0)
            sample(71,920)
            sample(81,920)         # Buffering.
            sample(151,990)        # Missing polls.
            sample(161,1000)
            sample(170,1009)
            self.assertFalse(b.history(h))
            sample(171,1010,0)
            self.assertEqual(b.history(h)['0']['time'],1010)

    def test_completed_file_keeps_original_position_and_order_until_reset(self):
        _,(path,next_path,_) = self.smb_fixture()
        track = b.new_tracker()
        self.watched(track,path,1260000)
        first = b.history(h)['0']
        self.assertGreaterEqual(first['percent'],90)
        track.observe(self.point(path,currentPosition=1359000))
        self.watched(track,next_path)
        track.finish()
        rows = b.history(h)
        self.assertEqual(rows['0']['time'],1359)
        self.assertGreater(rows['2']['rev'],rows['0']['rev'])
        self.watched(track,path)
        track.finish()
        self.assertEqual(b.history(h),rows)
        for pos in (43,1369):
            event = self.player_return(pos,rows['0']['rev'])
            event['zidooRev'] = rows['0']['rev']  # A client cannot claim the SMB session.
            self.assertEqual(b.dispatch('progress',event),rows['0'])
        self.assertEqual(b.history(h),rows)
        b.dispatch('progress',dict(hash=h,id=0,rev=rows['0']['rev'],action='reset',time=0,duration=0,percent=0))
        self.watched(track,path)
        self.assertEqual(b.history(h)['0']['time'],463)

    def test_first_play_can_finish_credits_but_replay_preserves_completion(self):
        self.zidoo_files()
        def save(session,seq,seconds,rev):
            event = self.player_return(seconds,rev,session=session)
            event['report'].update(seq=seq,started=12345)
            return b.dispatch('progress',event)
        first = save(30,1,1250,0)
        final = save(30,2,1368,first['rev'])
        self.assertEqual(final['time'],1368)
        self.assertEqual(save(30,3,200,final['rev']),final)
        self.assertEqual(save(31,1,1369,final['rev']),final)
        self.assertEqual(save(31,2,1360,final['rev']),final)

    def test_smb_alternate_cut_replay_only_applies_to_one_launch(self):
        paths,(first,second,_) = self.smb_fixture()
        old = b.dispatch('progress',self.player_return(310))
        track = b.new_tracker()
        with patch.object(b,'ACTIVE_TRACKER',track),patch.object(b,'open_smb',return_value=self.point(first)['video']), \
                patch.object(b,'zidoo_request',return_value={'status':200}) as command:
            b.zidoo_open(dict(url=paths[0],replay=True))
            command.assert_called_once_with(b.ZIDOO_HOST,'/ZidooVideoPlay/seekTo?positon=0')
            self.watched(track,first)
            self.watched(track,second,580000)
            self.assertEqual(b.history(h)['0'],old)
            self.assertEqual(b.history(h)['2']['time'],580)
            b.zidoo_open(dict(url=paths[0]))
            command.assert_called_with(b.ZIDOO_HOST,'/ZidooVideoPlay/seekTo?positon=310000')
            self.watched(track,first)
            self.assertEqual(b.history(h)['0']['time'],463)

    def test_smb_restart_gap_and_native_next_without_launch(self):
        _, (a,c,_)=self.smb_fixture()
        samples=self.samples(a,1362000)+[dict(status=806),dict(status=806)]+self.samples(c,503000)
        with patch.object(b,'ZIDOO_WAKE') as wake,patch.object(b,'zidoo_status',side_effect=samples), \
                patch('zidoo.monotonic',side_effect=[0,10,20,30,110,120,130,140]), \
                patch.object(b,'zidoo_request') as control,patch.object(b,'INTERVAL',10):
            wake.wait.side_effect=[False]*len(samples)+[KeyboardInterrupt]
            self.assertRaises(KeyboardInterrupt,b.zidoo_worker,b.ZIDOO_HOST)
            self.assertEqual([x.args[0] for x in wake.wait.call_args_list],[0,10,10,10,10,10,60,10,10,10,10])
            self.assertEqual(b.history(h)['2']['time'],503)
            self.assertEqual(b.history(h)['0']['percent'],99)
            control.assert_not_called()

    def test_smb_discovery_recovers_after_outage(self):
        _, (a,_,_)=self.smb_fixture()
        with patch.object(b,'ZIDOO_WAKE') as wake,patch.object(b,'INTERVAL',10), \
                patch('zidoo.monotonic',side_effect=[0,10,20,30]), \
                patch.object(b,'zidoo_status',side_effect=[TimeoutError]*5+self.samples(a)):
            wake.wait.side_effect=[False]*9+[KeyboardInterrupt]
            self.assertRaises(KeyboardInterrupt,b.zidoo_worker,b.ZIDOO_HOST)
            self.assertEqual([x.args[0] for x in wake.wait.call_args_list],[0,20,40,80,120,120,10,10,10,10])
            self.assertEqual(b.history(h)['0']['time'],463)

    def test_smb_paused_restart_and_handoff(self):
        _, (a,_,_)=self.smb_fixture()
        track=b.new_tracker()
        paused=self.point(a,status=0,currentPosition=503000)
        first=b.dispatch('progress',self.player_return(6))
        track.observe(paused)
        track.observe(dict(status=806))
        self.assertEqual(b.history(h)['0'],first)
        self.watched(track,a,498000)
        track.observe(paused)
        latest=b.history(h)['0']
        self.assertEqual(latest['time'],503)
        other=b.dispatch('progress',self.player_return(643,latest['rev']))
        track.observe(paused)
        track.observe(dict(status=806))
        self.assertEqual(b.history(h)['0'],other)

    def test_smb_exact_file_only(self):
        _, (a,c,d)=self.smb_fixture()
        track=b.new_tracker()
        for path in (a.replace('nas#','x#'),a.replace('Сезон 1','Другая'),a.replace(h,h+'/..'),
                     b.LAMPA_ORIGIN+a,a.replace(h,h.upper()),a+'!'):
            self.assertEqual(track.observe(self.point(path)),'idle')
        with patch.dict(self.fs[0],priority=0):
            self.assertEqual(track.observe(self.point(a)),'idle')
        self.assertFalse(b.history(h))
        self.assertEqual(self.watched(track,a),'tracking')
        with patch.dict(self.fs[0],name=self.fs[1]['name']):
            self.assertRaises(b.Issue,track.observe,self.point(a,currentPosition=99000))

    @patch('downloads.time.sleep')
    @patch('downloads.zidoo_request')
    def test_smb_open_confirm_and_seek(self,request,sleep):
        paths,(a,c,d)=self.smb_fixture()
        b.progress(self.t,dict(id=2,rev=0,time=151,duration=1370,percent=0,action='save'))
        samples=iter([dict(status=200),self.point(a),dict(status=806),self.point(c,status=0),
                      self.point(c),dict(status=200)])
        def send(host,route):
            self.assertEqual(host,b.ZIDOO_HOST)
            self.assertFalse(b.LOCK.locked())
            return next(samples)
        request.side_effect=send
        self.assertEqual(b.zidoo_open(dict(url=paths[2],path=d,host='other')),dict(ok=True))
        calls=[call.args[1] for call in request.call_args_list]
        self.assertEqual(calls[0],'/ZidooFileControl/openFile?path='+b.quote(c,safe='')+'&videoplaymode=0')
        self.assertIn('%23',calls[0])
        self.assertIn('%20',calls[0])
        self.assertEqual(calls[1:-1],['/ZidooVideoPlay/getPlayStatus']*4)
        self.assertEqual(calls[-1],'/ZidooVideoPlay/seekTo?positon=151000')
        samples=iter([dict(status=200),self.point(c,currentPosition=151000),dict(status=200)])
        self.assertEqual(b.zidoo_open(dict(url=paths[2],restart=True)),dict(ok=True))
        self.assertEqual(request.call_args.args[1],'/ZidooVideoPlay/seekTo?positon=0')
        self.assertEqual(b.history(self.t['hash'])['2']['time'],151)

    @patch('downloads.time.sleep')
    @patch('downloads.zidoo_request')
    def test_smb_no_seek_wrong_file_no_duplicate(self,request,sleep):
        paths,(a,c,d)=self.smb_fixture()
        b.progress(self.t,dict(id=0,rev=0,time=151,duration=1370,percent=0,action='save'))
        request.return_value=self.point(c)
        self.assertRaises(b.Issue,b.zidoo_open,dict(url=paths[0]))
        calls=[call.args[1] for call in request.call_args_list]
        self.assertEqual(sum('openFile' in s for s in calls),1)
        self.assertFalse(any('seekTo' in s for s in calls))
        request.side_effect=TimeoutError()
        self.assertRaises(b.Issue,b.zidoo_open,dict(url=paths[0]))
        self.assertFalse(b.ZIDOO_OPENING.locked())

    @patch('downloads.zidoo_request')
    def test_smb_refuse_untrusted(self,request):
        paths,(a,c,d)=self.smb_fixture()
        for url in (a,None,paths[0].replace('/0/','/2/'),'http://example.test'+paths[0]):
            self.assertRaises(b.Issue,b.zidoo_open,dict(url=url))
        for bad in (dict(progress=.99),dict(priority=0),dict(name='../a.mkv')):
            with patch.dict(self.fs[0],**bad):
                self.assertRaises(b.Issue,b.zidoo_open,dict(url=paths[0]))
        with patch.dict(self.t,category='other'):
            self.assertRaises(b.Issue,b.zidoo_open,dict(url=paths[0]))
        with patch.object(b,'ZIDOO_STATE','disabled'):
            self.assertRaises(b.Issue,b.zidoo_open,dict(url=paths[0]))
        with b.ZIDOO_OPENING:
            self.assertRaises(b.Issue,b.zidoo_open,dict(url=paths[0]))
        request.assert_not_called()

    def test_zidoo_play_pause_seek_and_next(self):
        from contextlib import redirect_stdout
        paths=self.zidoo_files()
        track=b.new_tracker()
        # Real Zidoo shape: relative NAS URL, spaces decoded, milliseconds.
        def sample(i,**kw):
            return track.observe(self.point(paths[i].replace('%20',' '),**kw))
        log=io.StringIO()
        with redirect_stdout(log):
            self.assertEqual(self.watched(track,paths[0].replace('%20',' ')),'tracking')
            first=b.history(h)['0']
            self.assertEqual((first['time'],first['duration'],first['percent']),(463,1370,34))
            for changes in ({},{'status':0,'currentPosition':500000},{'currentPosition':0},
                            {'currentPosition':4000},{'currentPosition':463999}):
                sample(0,**changes)
            self.assertEqual(b.history(h)['0'],first)
            sample(0,currentPosition=270500)
            self.assertEqual(b.history(h)['0']['time'],270)
            sample(0,currentPosition=1300500)
            self.assertEqual(sample(2,currentPosition=7654),'waiting')
            self.assertNotIn('2',b.history(h))
            self.watched(track,paths[2],37654)
            self.assertEqual(track.observe(dict(status=806)),'idle')
        self.assertIn('source=zidoo',log.getvalue())
        self.assertNotIn(h,log.getvalue())
        self.assertNotIn(b.ticket(h,0),log.getvalue())
        row=b.dispatch('list',{})['items'][0]
        self.assertEqual(row['history']['0']['percent'],95)
        self.assertEqual(row['history']['2']['time'],37)
        self.assertGreater(row['history']['2']['rev'],row['history']['0']['rev'])
        self.assertEqual(len(row['tracks']),3)

    def test_zidoo_rejects_foreign_or_invalid_data(self):
        path=self.zidoo_files()[0]
        tracker=b.new_tracker()
        for bad in ('',None,'/mnt/smb/film.mkv','http://example.test'+path,
                    path.replace('/0/','/2/'),path.replace(b.ticket(h,0),'f'*64)):
            self.assertEqual(tracker.observe(self.point(bad)),'idle')
        for change in (dict(currentPosition=True),dict(currentPosition=-1),dict(duration=5000),
                       dict(duration=0),dict(duration=604800001),dict(currentPosition='12345')):
            self.assertRaises(b.Issue,tracker.observe,self.point(path,**change))
        with patch.dict(self.t,category='other'):
            self.assertRaises(b.Issue,self.watched,tracker,path)
        with patch.dict(self.fs[0],priority=0):
            self.assertRaises(b.Issue,tracker.observe,self.point(path))
        self.assertFalse(b.history(h))
        self.assertEqual(tracker.observe(self.point(b.LAMPA_ORIGIN+path)),'tracking')

    def test_zidoo_respects_xiaomi_and_reset(self):
        paths=self.zidoo_files()
        tracker=b.new_tracker()
        def xiaomi(i,rev,seconds):
            return b.dispatch('progress',dict(hash=h,id=i,rev=rev,action='save',time=seconds,
                percent=15,duration=1370,report=dict(source='timeline',session=731,episode=i+1)))
        self.watched(tracker,paths[0])
        other=xiaomi(2,0,180)
        tracker.observe(self.point(paths[0],currentPosition=480000))
        self.assertEqual(b.history(h)['2'],other)
        current=xiaomi(0,b.history(h)['0']['rev'],300)
        self.assertEqual(tracker.observe(self.point(paths[0],currentPosition=500000)),'tracking')
        self.assertEqual(b.history(h)['0'],current)
        tracker.observe(dict(status=806))
        self.assertEqual(b.history(h)['0']['time'],500)
        self.watched(tracker,paths[0],600000)
        reset=b.dispatch('progress',dict(hash=h,id=0,rev=b.history(h)['0']['rev'],
                         time=0,duration=0,percent=0,action='reset'))
        self.assertEqual(tracker.observe(self.point(paths[0],currentPosition=610000)),'conflict')
        tracker.observe(dict(status=806))
        self.assertEqual(b.history(h)['0'],reset)
        self.assertEqual(xiaomi(2,other['rev'],350)['time'],350)

    def player_return(self, seconds, rev=0, source='timeline', session=10):
        return dict(hash=h,id=0,rev=rev,action='save',time=seconds,percent=1,duration=1370,
                    report=dict(source=source,session=session,episode=1))

    def test_played_at_keeps_separate_player_and_zidoo_dates(self):
        _,(_,second,_)=self.smb_fixture()
        with patch('history.time.time_ns',return_value=1_000_000_000):
            first=b.dispatch('progress',self.player_return(137))
        with patch('history.time.time_ns',return_value=2_000_000_000):
            self.watched(b.new_tracker(),second,274000)
        with patch('history.time.time_ns',return_value=3_000_000_000):
            done=b.dispatch('progress',dict(hash=h,id=3,rev=0,action='done',time=1370,duration=1370,percent=100))
        b.init_history()
        history=b.history(h)
        self.assertEqual(history['0'],first)
        self.assertEqual(history['2']['time'],274)
        self.assertEqual(history['3'],done)
        for point in history.values():
            self.assertEqual(set(point),{'rev','time','duration','percent'})
        for row in (b.dispatch('list',{})['items'][0],b.dispatch('files',dict(hash=h))):
            self.assertEqual(row['history'],history)
            self.assertEqual(row['playedAt'],{'0':1000,'2':2000})
            self.assertEqual(row['lastWatched'],3000)
        b.dispatch('progress',dict(hash=h,id=2,rev=history['2']['rev'],action='reset',time=0,duration=0,percent=0))
        self.assertEqual(b.library_metadata([h])[h]['playedAt'],{'0':1000})

    def test_played_at_excludes_import_and_manual_finish(self):
        self.zidoo_files()
        imported=b.dispatch('progress',dict(hash=h,id=0,rev=0,action='import',time=137,duration=1370,percent=10))
        row=b.library_metadata([h])[h]
        self.assertFalse(row.get('playedAt'))
        self.assertNotIn('lastWatched',row)
        with patch('history.time.time_ns',return_value=1_000_000_000):
            played=b.dispatch('progress',self.player_return(274,imported['rev']))
        self.assertEqual(b.library_metadata([h])[h]['playedAt'],{'0':1000})
        with patch('history.time.time_ns',return_value=2_000_000_000):
            done=b.dispatch('progress',dict(hash=h,id=0,rev=played['rev'],action='done',time=1370,duration=1370,percent=100))
        row=b.dispatch('list',{})['items'][0]
        self.assertEqual(row['playedAt'],{})
        self.assertEqual(row['lastWatched'],2000)
        reset=b.dispatch('progress',dict(hash=h,id=0,rev=done['rev'],action='reset',time=0,duration=0,percent=0))
        row=b.library_metadata([h])[h]
        self.assertFalse(row.get('playedAt'))
        self.assertNotIn('lastWatched',row)
        with patch('history.time.time_ns',return_value=3_000_000_000):
            b.dispatch('progress',self.player_return(411,reset['rev']))
        self.assertEqual(b.library_metadata([h])[h]['playedAt'],{'0':3000})

    def test_pause_after_other_viewer_and_progress_after_resume(self):
        http,(smb,_,_) = self.smb_fixture()
        for path in (http[0],smb):
            track = b.new_tracker()
            self.watched(track,path,498000)
            d = self.player_return(643,b.history(h)['0']['rev'])
            with patch.object(b,'ACTIVE_TRACKER',track),patch.object(b,'zidoo_status',side_effect=TimeoutError):
                b.sync_before_return(d)
                latest = b.dispatch('progress',d)
            track.observe(self.point(path,status=0,currentPosition=503000))
            track.observe(dict(status=806))
            self.assertEqual(b.history(h)['0'],latest)
            self.watched(track,path,309000)
            self.assertEqual(b.history(h)['0']['time'],309)

    def test_lost_ack_extends_only_the_same_uninterrupted_session(self):
        self.zidoo_files()
        def send(seq,seconds,rev=0,session=31):
            d = self.player_return(seconds,rev,session=session)
            d['report'].update(seq=seq,started=12345,retry=seq>1)
            return b.dispatch('progress',d)
        first = send(1,105)
        b.init_history()
        second = send(2,112)
        self.assertGreater(second['rev'],first['rev'])
        self.assertEqual(send(2,112),second)
        self.assertRaises(b.Issue,send,1,105)
        self.assertRaises(b.Issue,send,3,118,0,45)
        other = send(1,51,second['rev'],45)
        self.assertRaises(b.Issue,send,3,118,second['rev'])
        manual = b.dispatch('progress',dict(hash=h,id=0,rev=other['rev'],action='reset',time=0,percent=0,duration=0))
        self.assertRaises(b.Issue,send,2,118,other['rev'],45)
        self.assertEqual(b.history(h)['0'],manual)

    def test_return_after_zidoo_exit_wins_even_if_shorter(self):
        _, (a,_,_)=self.smb_fixture()
        track=b.new_tracker()
        self.watched(track,a,499000)
        launch_rev=b.history(h)['0']['rev']
        track.observe(self.point(a,currentPosition=1000000))
        track.observe(dict(status=806))
        for n,source in enumerate(('timeline','handler','view')):
            result=b.dispatch('progress',self.player_return(345-n,launch_rev,source,session=30+n))
            self.assertEqual(b.dispatch('files',dict(hash=h))['history']['0'],result)
            self.assertEqual(result['time'],345-n)
        self.assertRaises(b.Issue,b.dispatch,'progress',self.player_return(400,result['rev']+1))

    def test_return_during_smb_then_zidoo_exits_first_episode(self):
        _, (a,c,_)=self.smb_fixture()
        track=b.new_tracker()
        self.watched(track,a,370000)
        exit_point=b.dispatch('progress',self.player_return(1020))
        track.observe(self.point(a,currentPosition=400000))
        track.observe(self.point(a,status=0,currentPosition=403000))
        self.assertEqual(b.history(h)['0'],exit_point)
        track.observe(self.point(c,currentPosition=8800))
        self.assertNotIn('2',b.history(h))
        self.watched(track,c,38800)
        rows=b.history(h)
        self.assertEqual(rows['0']['time'],400)
        self.assertEqual(rows['2']['time'],38)
        self.assertGreater(rows['2']['rev'],rows['0']['rev'])
        b.init_history()
        self.assertEqual(b.history(h),rows)

    def test_exit_without_another_zidoo_tick(self):
        path=self.zidoo_files()[0]
        track=b.new_tracker()
        self.watched(track,path)
        b.dispatch('progress',self.player_return(1000))
        track.observe(dict(status=806))
        final=b.history(h)['0']
        self.assertEqual(final['time'],463)
        track.observe(dict(status=806))
        self.assertEqual(b.history(h)['0'],final)

    def test_close_between_polls_is_seen_before_android_return(self):
        _, (a,_,_)=self.smb_fixture()
        track=b.ACTIVE_TRACKER=b.new_tracker()
        self.watched(track,a)
        d=self.player_return(960)
        with patch.object(b,'zidoo_status',return_value=dict(status=806)) as poll:
            b.sync_before_return(dict(d,id=3))
            b.sync_before_return(dict(d,report=None))
            poll.assert_not_called()
            b.sync_before_return(d)
            result=b.dispatch('progress',d)
            b.sync_before_return(d)
            poll.assert_called_once_with(b.ZIDOO_HOST)
        track.observe(dict(status=806))
        self.assertEqual(b.history(h)['0'],result)
        self.assertEqual(result['time'],960)

    def test_timeout_during_return_is_not_an_exit(self):
        _, (a,_,_)=self.smb_fixture()
        track=b.ACTIVE_TRACKER=b.new_tracker()
        self.watched(track,a)
        d=self.player_return(1020)
        with patch.object(b,'zidoo_status',side_effect=TimeoutError):
            b.sync_before_return(d)
            result=b.dispatch('progress',d)
        track.observe(self.point(a,currentPosition=485000))
        self.assertEqual(b.history(h)['0'],result)
        track.observe(dict(status=806))
        self.assertEqual(b.history(h)['0']['time'],485)

    def test_manual_changes_survive_old_returns_and_restart(self):
        self.zidoo_files()
        for action,s,p in [('reset',0,0),('done',1370,100)]:
            old=b.history(h).get('0',{}).get('rev',0)
            manual=dict(hash=h,id=0,rev=old,time=s,duration=s,percent=p,action=action)
            mark=b.dispatch('progress',manual)
            b.init_history()
            self.assertRaises(b.Issue,b.dispatch,'progress',self.player_return(700,old))
            self.assertRaises(b.Issue,b.dispatch,'progress',dict(manual,report=self.player_return(1)['report']))
            new=b.dispatch('progress',self.player_return(750,mark['rev']))
            self.assertRaises(b.Issue,b.dispatch,'progress',self.player_return(701,old))
            self.assertEqual(b.history(h)['0'],new)

    def test_beta1_upgrade_preserves_order_seasons_and_resets(self):
        self.zidoo_files()
        # Reproduce the old schema in the temporary test volume only.
        with closing(b.sqlite3.connect(b.DB)) as db, db:
            db.execute('DROP TABLE manual_changes')
            db.execute('INSERT INTO imports VALUES(1)')
            db.execute('INSERT INTO seasons VALUES(?,3)',(h,))
            db.execute('INSERT INTO progress VALUES(41,?,2,902,1440,63)',(h,))
            db.execute('INSERT INTO progress VALUES(52,?,0,0,0,0)',(h,))
        old=b.history(h)
        b.init_history()
        self.assertEqual(b.history(h),old)
        self.assertEqual(b.season_number(h),3)
        self.assertRaises(b.Issue,b.dispatch,'progress',self.player_return(940,30))
        first=b.dispatch('progress',self.player_return(300,52))
        b.init_history()
        last=b.dispatch('progress',self.player_return(200,52))
        self.assertGreater(last['rev'],first['rev'])
        self.assertEqual(last['time'],200)
        with closing(b.sqlite3.connect(b.DB)) as db:
            self.assertEqual(db.execute('SELECT id FROM imports').fetchall(),[(1,)])

    @patch('downloads.http.client.HTTPConnection')
    def test_zidoo_network(self,conn):
        host='10.1.1.20'
        reply=conn.return_value.getresponse.return_value
        reply.status=200
        reply.read.return_value=b'{"status":806}'
        self.assertEqual(b.zidoo_status(host),dict(status=806))
        conn.assert_called_once_with(host,9529,timeout=2)
        conn.return_value.request.assert_called_once_with('GET','/ZidooVideoPlay/getPlayStatus')
        for status,body in ((302,b''),(200,b'{"status":804}'),(200,b' '*65537),(200,b'[]')):
            reply.status=status
            reply.read.return_value=body
            self.assertRaises(b.Issue,b.zidoo_status,host)
        reply.read.side_effect=TimeoutError()
        self.assertRaises(TimeoutError,b.zidoo_status,host)
        self.assertEqual(conn.return_value.close.call_count,6)

    def test_zidoo_worker_recovers(self):
        paths=self.zidoo_files()
        samples=iter([dict(status=806),TimeoutError()]+self.samples(paths[0],468000))
        def poll(host):
            self.assertFalse(b.LOCK.locked())
            item=next(samples)
            if isinstance(item,Exception):
                raise item
            return item
        with patch.object(b,'ZIDOO_STATE','idle'),patch.object(b,'zidoo_status',side_effect=poll), \
             patch('zidoo.monotonic',side_effect=[0,10,20,30]), \
             patch.object(b,'ZIDOO_WAKE') as wake,patch.object(b,'INTERVAL',10):
            wake.wait.side_effect=[True]+[False]*5+[KeyboardInterrupt]
            self.assertRaises(KeyboardInterrupt,b.zidoo_worker,'10.0.0.5')
            self.assertEqual(b.ZIDOO_STATE,'tracking')
            self.assertEqual([x.args[0] for x in wake.wait.call_args_list],[None,10,20,10,10,10,10])
            self.assertEqual(b.history(h)['0']['time'],468)

    def test_zidoo_config(self):
        with patch.object(b,'ZIDOO_STATE','disabled'),patch.object(b.threading,'Thread') as thread:
            for host in ('','127.0.0.1','http://other','8.8.8.8','169.254.169.254'):
                with patch.object(b,'ZIDOO_HOST',host):
                    b.start_zidoo()
            thread.assert_not_called()
            with patch.object(b,'ZIDOO_HOST','10.0.0.55'):
                b.start_zidoo()
            thread.return_value.start.assert_called_once()

    def test_torrserver_config(self):
        self.assertEqual(settings.torrserver_config(' '),('lampa',''))
        self.assertEqual(settings.torrserver_config(' OFF '),('off',''))
        for base in ('http://10.0.0.21:8090','https://media.test/nas/ts','http://server'):
            self.assertEqual(settings.torrserver_config(' '+base+'/ '),('custom',base))
        for url in ('http://user:example@host','https://host/?auth=private','http://host#tag',
                    'http://host:99999','file:///tmp','http://host/../ts','http://','http://host:0'):
            self.assertEqual(settings.torrserver_config(url),('invalid',''))
        b.add(dict(uri=uri,key='ln-tv-123'))
        for mode in ('off','invalid'):
            with patch.object(b,'TORRSERVER_MODE',mode):
                row=b.dispatch('files',dict(hash=h))
                self.assertFalse(any(f['online'] for f in row['files']))
                self.assertRaises(b.Issue,b.dispatch,'online',dict(hash=h,key='ln-tv-123',id=0,
                                  name=self.fs[0]['name'],size=6,session=11))
    def test_online_validation(self):
        b.add(dict(uri=uri,key='ln-tv-123'))
        f=self.fs[0]
        self.t.update(magnet_uri=uri+'&tr=https://tracker.test/private-passkey',state='queuedDL')
        self.calls.clear()
        args=dict(hash=h,key='ln-tv-123',id=0,name=f['name'],size=6,session=11)
        row=b.dispatch('files',dict(hash=h))
        self.assertTrue(row['files'][0]['online'])
        self.assertFalse(row['files'][0]['url'])
        self.assertEqual(b.dispatch('online',args)['link'],'magnet:?xt=urn:btih:'+h)
        for change in (dict(id=True),dict(size=7),dict(name='other'),dict(key='ln-tv-321'),dict(session=-1)):
            self.assertRaises(b.Issue,b.dispatch,'online',dict(args,**change))
        for change in (dict(priority=0),dict(progress=1)):
            with patch.dict(f,change):self.assertRaises(b.Issue,b.dispatch,'online',args)
        for change in (dict(state='error'),dict(state='stoppedDL'),dict(state='moving'),dict(category='other'),
                       dict(tags=self.t['tags']+','+b.PICK),dict(infohash_v1=''),dict(tags=b.TAG+',ln-movie-123')):
            with patch.dict(self.t,change):self.assertRaises(b.Issue,b.dispatch,'online',args)
        with patch.object(b,'PREVIEW',True):self.assertRaises(b.Issue,b.dispatch,'online',args)
        for self.properties in ({'private':True},{'is_private':True},{}):
            self.assertRaises(b.Issue,b.dispatch,'online',args)
        self.assertTrue(all(fields is None for method,fields in self.calls))
        self.assertEqual(b.history(h),{})

    def test_online_history_and_ready_handoff(self):
        b.add(dict(uri=uri,key='ln-tv-123'))
        self.t['infohash_v1']=h
        f=self.fs[1]
        f['progress']=.4
        args=dict(hash=h,key='ln-tv-123',id=2,name=f['name'],size=6,session=23)
        proof=b.dispatch('online',args)['proof']
        self.assertRaises(b.Issue,b.stream,h,2,proof)
        self.assertRaises(b.Issue,b.stream,h,2,b.ticket(h,2))
        report=dict(source='timeline',session=23,online=proof)
        data=dict(hash=h,id=2,time=760,duration=1400,percent=54,rev=0,action='save',report=report)
        for change in (dict(id=0),dict(report=None),dict(report=dict(report,session=25)),
                       dict(report=dict(report,online=b.ticket(h,2))),dict(action='done',percent=100)):
            self.assertRaises(b.Issue,b.dispatch,'progress',dict(data,**change))
        first=b.dispatch('progress',data)
        self.assertEqual(b.dispatch('online',args)['history']['2'],first)
        row=b.dispatch('list',{})['items'][0]
        self.assertTrue(row['tracks'][1]['online'])
        self.assertFalse(row['tracks'][1]['ready'])
        other=b.dispatch('online',dict(args,session=24))
        second=dict(report,source='handler',session=24,online=other['proof'])
        self.assertRaises(b.Issue,b.dispatch,'progress',dict(data,report=dict(second,retry=True)))
        b.dispatch('progress',dict(data,time=530,report=second))
        f['progress']=1
        path=b.ROOT/h/f['name']
        path.parent.mkdir(parents=True)
        path.write_bytes(b'123456')
        self.assertEqual(b.dispatch('online',args),dict(ready=True))
        self.assertEqual(b.dispatch('files',args)['history']['2']['time'],530)
        last=b.dispatch('progress',dict(data,time=800,rev=first['rev']))
        b.dispatch('progress',dict(data,time=830,report=None,rev=last['rev']))
        self.assertEqual(list(b.history(h)),['2'])
        self.assertEqual(b.history(h)['2']['time'],830)

    def test_history(self):
        b.add(dict(uri=uri,key='ln-tv-123'))
        payload=dict(hash=h,id=0,time=872,duration=1450,percent=60,rev=0,action='save')
        save=lambda **args:b.dispatch('progress',dict(payload,**args))
        self.assertRaises(b.Issue,save)
        f=self.fs[0]
        f['progress']=1
        file=b.ROOT/h/f['name']
        file.parent.mkdir(parents=True)
        file.write_bytes(b'123456')
        self.assertFalse(b.dispatch('list',{})['items'][0]['history'])
        for bad in [dict(id=1),dict(id=True),dict(time=-1),dict(time=10000),dict(action='bad'),dict(percent=105),
                    dict(action='reset'),dict(rev=7),dict(id=2),dict(duration=1.5)]:
            self.assertRaises(b.Issue,save,**bad)
        self.assertRaises(b.Issue,save,report=dict(source='invalid',session=1))
        first=save(report=dict(source='timeline',session=643,episode=10))
        b.init_history()
        row=b.dispatch('list',{})['items'][0]
        self.assertEqual(row['history']['0'],first)
        self.assertTrue(row['tracks'][0]['ready'])
        self.assertFalse(row['tracks'][1]['ready'])
        self.assertEqual(b.dispatch('files',dict(hash=h))['history']['0']['time'],872)
        self.assertRaises(b.Issue,save)
        self.assertRaises(b.Issue,save,action='import',rev=first['rev'])
        second=save(rev=first['rev'],time=1450,percent=100,action='done')
        self.assertGreater(second['rev'],first['rev'])
        cleared=save(rev=second['rev'],time=0,duration=0,percent=0,action='reset')
        self.assertEqual(cleared['percent'],0)
        self.assertRaises(b.Issue,save,rev=second['rev'])
        self.assertRaises(b.Issue,save,rev=0,action='import')
        self.assertEqual(save(rev=cleared['rev'])['time'],872)
        self.t['category']='other'
        self.assertRaises(b.Issue,save)
    def test_video_counts(self):
        b.add(dict(uri=uri,key='ln-tv-123'))
        self.fs[0]['progress']=1
        self.fs[1]['progress']=1
        self.fs[2]['priority']=0
        self.fs.append(dict(name='Subtitle.srt',size=10,progress=1,priority=1,index=6))
        f=b.ROOT/h/self.fs[0]['name']
        f.parent.mkdir(parents=True)
        f.write_bytes(b'123456')
        row=b.dispatch('list',{})['items'][0]
        self.assertEqual((row['ready'],row['total']),(1,2))
        self.assertEqual(sum(bool(x['url']) for x in b.dispatch('files',dict(hash=h))['files']),1)
        self.t['state']='missingFiles'
        self.assertEqual(b.dispatch('list',{})['items'][0]['ready'],0)
    def test_stack_env(self):
        # Synthetic only. Never read credentials from the environment.
        env={k:v for k,v in os.environ.items() if not k.startswith('QBT_')}
        pw = chr(34) + "Mock" + chr(92) + "Demo'example#!123"
        with tempfile.TemporaryDirectory(dir='.') as tmp:
            f=Path(tmp)/'stack.env'
            args=['docker','compose','--env-file',str(f),'-f','fixtures/lampac.yml','config','--format','json']
            for prefix in ('','raw:'):
                f.write_text('QBT_USER=admin'+chr(10)+'QBT_PASSWORD='+prefix+pw+chr(10))
                out=subprocess.run(args,capture_output=True,env=env)
                if not prefix:
                    self.assertTrue(out.returncode and b'unterminated quoted value' in out.stderr)
                    continue
                self.assertEqual(out.returncode,0)
                srv=json.loads(out.stdout)['services']['lampa-vault']
                import runpy
                with patch.dict(os.environ,srv['environment']):
                    scope=runpy.run_path('downloads.py')
                    self.assertEqual(scope['PASSWORD'],pw)
                    self.assertEqual(scope['USER'],'admin')
                    self.assertNotIn(pw,scope['plugin']())
        self.assertEqual(b.web_password('raw:raw:example'),'raw:example')
        self.assertEqual(b.web_password('example'),'example')

    @patch('downloads.disk_free',return_value=5*1024**3)
    def test_one_file_large_release(self,free):
        for f,n in zip(self.fs,[21,4,25]):
            f['size']=n*1024**3
        result=b.add(dict(uri=uri,pick=True,key='ln-tv-23'))
        self.t['size']=sum(f['size'] for f in self.fs)
        self.assertEqual(self.t['state'],'stoppedDL')
        self.assertFalse(any(m=='start' for m,d in self.calls))
        b.dispatch('choose',dict(hash=h,ids=[2],selection=result['selection']))
        self.assertEqual([x['priority'] for x in self.fs],[0,1,0])
        self.assertEqual(self.t['state'],'downloading')
        self.assertEqual(sum(f['size'] for f in self.fs if f['priority']),4*1024**3)
    def nnm_request(self,conn,status,location='',body=b'',probe=True,topic='123',pick=True):
        r=io.BytesIO(body)
        r.status=status
        r.getheader=lambda name, default: location if name=='Location' else default
        conn.return_value.getresponse.return_value=r
        data=json.dumps(dict(topic=topic,pick=pick,key='ln-tv-123',uri='wrong',blob='wrong')).encode()
        hdr={"Origin":b.LAMPA_ORIGIN,"Host":b.WEB_HOST,"Content-Length":str(len(data)),
             "X-Lampa-Vault":"1","Content-Type":"application/json"}
        headers=BytesParser().parsebytes(('\r\n'.join(k+': '+v for k,v in hdr.items())+'\r\n\r\n').encode())
        return api.Handler.serve(SimpleNamespace(path='/_nas/nnm-check' if probe else '/_nas/add',
            command='POST',headers=headers,rfile=io.BytesIO(data),reply=lambda d: d))

    @patch('downloads.http.client.HTTPConnection')
    def test_nnm_check_only(self,c):
        self.assertEqual(self.nnm_request(c,302,uri),{'kind':'magnet'})
        c.assert_called_once_with('lampac',9118,timeout=18)
        c.return_value.request.assert_called_once_with('GET','/nnmclub/parsemagnet?id=123')
        c.return_value.close.assert_called_once()
        self.assertEqual(self.nnm_request(c,200,body=uri.encode()),{'kind':'magnet'})
        self.assertEqual(self.calls,[])

    @patch('downloads.http.client.HTTPConnection')
    def test_nnm_pick(self,c):
        result=self.nnm_request(c,302,uri,probe=False)
        self.assertTrue(result['selection'])
        self.assertEqual(result['hash'],h)
        self.assertTrue(result['pick'])
        self.assertFalse(result['existing'])
        self.assertEqual(self.addargs['stopCondition'],'MetadataReceived')
        self.assertIn('ln-tv-123',self.addargs['tags'])
        self.assertNotIn('ws=',self.addargs['urls'])
        self.assertEqual(self.t['state'],'stoppedDL')
        b.dispatch('choose',dict(hash=h,ids=[2],selection=result['selection']))
        self.assertEqual([x['priority'] for x in self.fs],[0,1,0])

    @patch('downloads.http.client.HTTPConnection')
    def test_nnm_file(self,c):
        raw=b'd4:infod4:name1:x6:pieces20:01234567890123456789ee'
        self.assertEqual(self.nnm_request(c,200,body=raw),dict(kind='.torrent'))
        self.assertFalse(self.calls)
        self.assertTrue(self.nnm_request(c,200,body=raw,probe=False)['pick'])
        self.assertEqual(self.addargs['stopped'],'true')

    @patch('downloads.http.client.HTTPConnection')
    def test_nnm_all(self,c):
        self.assertFalse(self.nnm_request(c,307,uri,probe=False,pick=False)['pick'])
        self.assertEqual(self.addargs['stopCondition'],'MetadataReceived')
        self.assertEqual(self.addargs['stopped'],'false')

    @patch('downloads.http.client.HTTPConnection')
    def test_nnm_rejected(self,c):
        for topic in (None,False,123,'0','-1','1&x=3','https://invalid','2/3','5\n','9'*13):
            self.assertRaises(b.Issue,self.nnm_request,c,302,uri,probe=False,topic=topic)
        c.assert_not_called()
        for code,loc,body in [(302,'http://other/',b''),(302,'magnet:?xt=no',b''),(403,'',b''),
                              (200,'',b'error'),(200,'',b'disable'),(200,'',b'<html>'),(200,'',b'dx')]:
            self.assertRaises(b.Issue,self.nnm_request,c,code,loc,body,False)
        c.return_value.request.side_effect=TimeoutError()
        self.assertRaises(b.Issue,self.nnm_request,c,302,uri,probe=False)
        self.assertFalse(self.calls)

    def test_parser(self):
        with patch('builtins.print') as printer:
            b.dispatch('parser',dict(reason='timeout',nnm=True,pick=True,url='secret'))
            printer.assert_called_once_with('NAS parser','nnm','pick','timeout',flush=True)
            self.assertRaises(b.Issue,b.dispatch,'parser',dict(reason='network\nsecret'))
            self.assertEqual(self.calls,[])
    def more(self, *ids):
        row = b.dispatch('files',dict(hash=h))
        return dict(hash=h,ids=list(ids),choice=row['choice'],opened=row['opened'])

    def stale_seed(self):
        b.add(dict(uri=uri,key='ln-tv-23'))
        self.t.update(state='queuedUP',size=6,progress=1,amount_left=0,dlspeed=0)
        self.fs[0].update(progress=1,priority=6)
        for f in self.fs[1:]:f['priority']=0
        self.calls.clear()

    @patch('downloads.time.sleep')
    def test_additional_download_recovered_once(self,sleep):
        self.stale_seed()
        row=b.dispatch('choose',self.more(2))
        self.assertEqual(row['state'],'downloading')
        self.assertEqual(row['left'],6)
        self.assertEqual([f['priority'] for f in self.fs],[6,1,0])
        self.assertEqual([(k,v) for k,v in self.calls if k in ('stop','start')],
                         [('stop',dict(hashes=h)),('start',dict(hashes=h))])
        self.assertRaises(b.Issue,b.dispatch,'resume',dict(hash=h,retrySelection=True))

    @patch('downloads.time.sleep')
    def test_still_queued_after_retry_no_loop(self,sleep):
        self.stale_seed()
        self.fs[1]['priority']=1
        def q(method,fields=None,blob=None):
            res=self.q(method,fields,blob)
            if method=='start':self.t['state']='queuedUP'
            return res
        with patch.object(b,'q',q):
            b.dispatch('list',{})
            b.dispatch('files',dict(hash=h))
            self.assertFalse(any(v for k,v in self.calls))
            row=b.dispatch('resume',dict(hash=h,retrySelection=True))
            self.assertTrue(row['selectionStuck'])
            self.assertEqual([k for k,v in self.calls if v],['stop','start'])

    @patch('downloads.time.sleep')
    def test_recovery_protects_space_queue_and_pause(self,sleep):
        self.stale_seed()
        with patch.object(b,'disk_free',return_value=5):
            self.assertRaises(b.Issue,b.dispatch,'choose',self.more(2))
            self.assertFalse(any(v for k,v in self.calls))
            self.assertEqual(self.fs[1]['priority'],0)
        for state in ('queuedDL','stalledDL','forcedUP','checkingDL','downloading'):
            self.stale_seed()
            self.t['state']=state
            row=b.dispatch('choose',self.more(2))
            self.assertEqual(row['state'],state)
            self.assertEqual([k for k,v in self.calls if v],['filePrio'])
        self.stale_seed()
        sleep.side_effect=lambda _:self.t.update(state='stoppedUP')
        row=b.dispatch('choose',self.more(2))
        self.assertEqual(row['state'],'stoppedUP')
        self.assertFalse(any(k in ('stop','start') for k,v in self.calls))

    def test_choice_binds_task_and_file_list(self):
        self.stale_seed()
        self.t['added_on']=123
        cmd=self.more(2)
        with patch.object(b,'check_binding',side_effect=b.Issue('Источник изменился')):
            self.assertRaises(b.Issue,b.dispatch,'choose',cmd)
        for change in (dict(added_on=124), dict(tags=b.TAG+',ln-tv-999'), dict(state='stoppedDL')):
            with patch.dict(self.t,change):
                self.assertRaises(b.Issue,b.dispatch,'choose',cmd)
        for change in (dict(name='new.mkv'),dict(priority=1),dict(size=9)):
            with patch.dict(self.fs[1],change):
                self.assertRaises(b.Issue,b.dispatch,'choose',cmd)
        self.assertRaises(b.Issue,b.dispatch,'choose',dict(hash=h,ids=[2]))
        with patch.object(b.time,'monotonic',return_value=cmd['opened']+7201):
            self.assertRaises(b.Issue,b.dispatch,'choose',cmd)
        self.assertFalse(any(fields for _,fields in self.calls))

    def test_picker_rechecks_after_budget_and_partial_change(self):
        stage=b.add(dict(uri=uri,key='ln-tv-1',pick=True))
        self.assertRaises(b.Issue,b.add,dict(uri=uri,key='ln-tv-2'))
        cmd=dict(stage,ids=[2])
        with patch.object(b,'check_space',side_effect=lambda *_:self.t.update(added_on=888)):
            self.assertRaises(b.Issue,b.dispatch,'choose',cmd)
        self.assertFalse(any(k in ('start','removeTags','filePrio') for k,_ in self.calls))
        self.t.pop('added_on')
        def lose_reply(method,*args):
            result=self.q(method,*args)
            if method=='filePrio':
                raise b.Unavailable('offline')
            return result
        with patch.object(b,'q',lose_reply):
            self.assertRaisesRegex(b.Issue,'Снято: 2',b.dispatch,'choose',cmd)
        self.assertFalse(any(k in ('start','removeTags') for k,_ in self.calls))

    def test_download_all_awaits_metadata_and_checks_queue(self):
        def pending(method,*args):
            result=self.q(method,*args)
            if method=='add':
                self.t.update(state='metaDL',size=0)
            if method=='info?category=lampa':
                other='e'*40
                return [self.t,dict(self.t,hash=other,save_path=str(b.ROOT/other),tags=b.TAG,
                                    state='queuedDL',size=10)]
            return result
        with patch.object(b,'q',pending),patch.object(b,'disk_free',return_value=20):
            stage=b.add(dict(uri=uri,key='ln-tv-1'))
            self.assertTrue(stage['allFiles'])
            self.assertEqual(self.addargs['stopCondition'],'MetadataReceived')
            self.assertEqual(b.dispatch('files',stage)['files'],[])
            self.t.update(state='stoppedDL',size=18)
            b.dispatch('files',stage)
            self.assertIn('8 Б',b.dispatch('choose',stage)['notice'])
            self.assertFalse(any(k in ('start','removeTags','filePrio') for k,_ in self.calls))
            one=dict(hash=h,selection=stage['selection'],ids=[2])
            self.assertEqual(b.dispatch('choose',one)['state'],'downloading')
            self.assertEqual([x['priority'] for x in self.fs],[0,1,0])

    def test_full_conflict_immediately_exposes_safe_recovery(self):
        stage=b.add(dict(uri=uri,key='ln-tv-1',pick=True))
        with patch.object(b,'check_binding',side_effect=b.Issue('Источник изменился')):
            self.assertRaises(b.Issue,b.dispatch,'choose',dict(stage,allFiles=True))
        self.assertTrue(b.dispatch('list',{})['items'][0]['reopenSelection'])
        retry=b.dispatch('resume',dict(hash=h,key='ln-tv-1',addedOn=0,retryPicker=True))
        self.assertRaises(b.Issue,b.dispatch,'choose',dict(stage,allFiles=True))
        self.assertFalse(any(k in ('delete','start','removeTags','filePrio') for k,_ in self.calls))
        b.dispatch('discard',dict(retry,confirm=True))
        self.assertEqual([d['deleteFiles'] for k,d in self.calls if k=='delete'],['false'])

    def test_picker_recovery_never_starts_automatically(self):
        stage=b.add(dict(uri=uri,key='ln-tv-1',pick=True))
        b.init_history()
        self.assertTrue(b.dispatch('list',{})['items'][0]['reopenSelection'])
        self.assertRaises(b.Issue,b.dispatch,'choose',dict(stage,ids=[2]))
        retry=dict(hash=h,key='ln-tv-1',addedOn=0,retryPicker=True)
        self.assertRaises(b.Issue,b.dispatch,'resume',dict(retry,addedOn=1))
        again=b.dispatch('resume',retry)
        self.assertNotEqual(stage['selection'],again['selection'])
        self.assertFalse(any(k in ('start','removeTags','filePrio','delete') for k,_ in self.calls))
        def timeout(method,*args):
            if method=='start':
                raise b.Unavailable('offline')
            return self.q(method,*args)
        with patch.object(b,'q',timeout):
            self.assertTrue(b.dispatch('choose',dict(again,ids=[2]))['startPending'])
        b.init_history()
        self.assertTrue(b.dispatch('list',{})['items'][0]['startPending'])
        with patch.dict(self.fs[1],name='new.mkv'):
            self.assertRaises(b.Issue,b.dispatch,'resume',dict(hash=h,retryStart=True))
        self.assertNotIn('start',[k for k,_ in self.calls])
        self.assertEqual(b.dispatch('resume',dict(hash=h,retryStart=True))['state'],'downloading')
        b.init_history()
        self.assertFalse(b.pending_starts)

    def test_select(self):
        a=b.add(dict(uri=uri,pick=True,key='ln-tv-23'))
        self.assertEqual(self.addargs['stopCondition'],'MetadataReceived')
        self.assertNotIn('ws=',self.addargs['urls'])
        self.assertTrue(a['pick'])
        self.assertEqual(b.dispatch('list',{})['items'],[])
        for bad in [[],[1],[-1],['2']]:
            self.assertRaises(b.Issue,b.dispatch,'choose',dict(hash=h,ids=bad,selection=a['selection']))
        b.dispatch('choose',dict(hash=h,ids=[2,3],selection=a['selection']))
        self.assertEqual([x['priority'] for x in self.fs],[0,1,1])
        self.assertFalse(b.dispatch('files',dict(hash=h))['pick'])
        b.dispatch('choose',self.more(0))
        self.assertEqual([x['priority'] for x in self.fs],[1,1,1])
    def test_vault_accepts_existing_downloads_without_retagging(self):
        b.add(dict(uri=uri,key='ln-tv-123'))
        self.assertIn('lampa-vault-v1',b.flags(self.t))
        self.t['tags']='lampa-nas-v1,ln-tv-123'
        self.calls.clear()
        self.assertEqual(b.dispatch('list',{})['items'][0]['key'],'ln-tv-123')
        self.assertTrue(b.add(dict(uri=uri,key='ln-tv-123'))['existing'])
        self.assertFalse(any(m in ('add','addTags','removeTags') for m,_ in self.calls))
        for change in (dict(category='radarr'),dict(save_path='/data/other'),dict(tags='not-lampa-vault-v1')):
            self.assertFalse(b.owned(dict(self.t,**change)))

    def test_dup(self):
        b.add(dict(uri=uri))
        self.assertTrue(b.add(dict(uri=uri,pick=True))['existing'])
        self.assertEqual(self.addargs['stopCondition'],'MetadataReceived')
        for key,val in [('category','radarr'),('tags',''),('save_path','/data/books')]:
            with patch.dict(self.t,{key:val}):
                self.assertRaises(b.Issue,b.add,dict(uri=uri))
                self.assertEqual(b.dispatch('list',{})['items'],[])
        self.assertEqual(sum(m=='add' for m,f in self.calls),1)
    def test_torrent(self):
        info=b'd4:name1:x6:pieces20:01234567890123456789e'
        a=b.add(dict(blob=b64encode(b'd4:info'+info+b'e').decode(),pick=True))
        self.assertEqual(self.addargs['stopped'],'true')
        self.assertEqual(a['hash'],b.hashlib.sha1(info).hexdigest())
        self.assertRaises(b.Issue,b.torrent_id,b'<html>')
        self.assertRaises(b.Issue,b.magnet,'http://example.test/a.torrent')
    def test_video(self):
        b.add(dict(uri=uri))
        f=self.fs[0]
        self.assertFalse(b.dispatch('files',dict(hash=h))['files'][0]['url'])
        f['progress']=1
        file=b.ROOT/h/f['name']
        file.parent.mkdir(parents=True)
        file.write_bytes(b'123456')
        sig=b.ticket(h,0)
        self.assertIn('%23', b.stream(h,0,sig)[0])
        self.assertRaises(b.Issue,b.stream,h,0,'0'*64)
        self.assertRaises(b.Issue,b.stream,h,2,b.ticket(h,2))
        for bad in ['/etc/example.mkv','../outside.mkv','file.html']:
            with patch.dict(f,{'name':bad}):
                self.assertRaises(b.Issue,b.stream,h,0,sig)
        file.unlink()
        file.symlink_to(Path('backend.py').resolve())
        self.assertRaises(b.Issue,b.stream,h,0,sig)
    def test_multipart(self):
        client=b.Client("fixture", b.PASSWORD, b.PREVIEW)
        sent=[]
        def fake(req,timeout):
            sent.append(req)
            return io.BytesIO(b'Ok.')
        client.http.open=fake
        client.request('torrents/add',{'stopped':'true','category':'lampa'},b'test')
        req=sent[0]
        msg=BytesParser(policy=default).parsebytes(('Content-Type: '+req.get_header('Content-type')+'\r\n\r\n').encode()+req.data)
        self.assertEqual([p.get_payload(decode=True) for p in msg.iter_parts()],[b'true',b'lampa',b'test'])
    def test_login(self):
        for status, body, valid in [(204,b'',True),(200,b'Ok.',True),(200,b'Fails.',False),(200,b'',False)]:
            client=b.Client("fixture", b.PASSWORD, b.PREVIEW)
            def fake(req,timeout):
                if req.full_url.endswith('auth/login'):
                    res=io.BytesIO(body)
                    res.status=status
                    return res
                return io.BytesIO(b'v5.2.1' if req.full_url.endswith('version') else b'[]')
            client.http.open=fake
            with patch.object(client,'password','foo'):
                if valid:
                    self.assertEqual(client.call('info'),[])
                else:
                    self.assertRaises(b.Issue,client.call,'info')
                self.assertEqual(client.auth, valid)

    def test_destination_for_resume_and_files(self):
        for client,expected in [('192.168.10.30',True),('192.168.10.31',False)]:
            for path in ('/_nas/list','/_nas/files'):
                hdr={'Origin':b.LAMPA_ORIGIN,'Host':b.WEB_HOST,'Content-Length':'2','X-Lampa-Vault':'1',
                     'Content-Type':'application/json','X-Real-IP':client}
                headers=BytesParser().parsebytes(('\r\n'.join(k+': '+v for k,v in hdr.items())+'\r\n\r\n').encode())
                def serve():
                    return api.Handler.serve(SimpleNamespace(path=path,command='POST',headers=headers,rfile=io.BytesIO(b'{}'),reply=lambda d:d))
                with patch.object(b,'ZIDOO_HOST','192.168.10.30'), patch.object(b,'dispatch',side_effect=lambda *a: {'state':'normal','files':[],'progress':1}):
                    with patch.object(b,'smb_enabled',return_value=True):
                        self.assertIs(serve()['zidoo'],expected)
                    with patch.object(b,'smb_enabled',return_value=False):
                        self.assertNotIn('zidoo',serve())

    def test_origin(self):
        body=b'{}'
        hdr={"Origin":b.LAMPA_ORIGIN,"Host":b.WEB_HOST,"Content-Length":"2","X-Lampa-Vault":"1","Content-Type":"application/json"}
        def go():
            headers=BytesParser().parsebytes(('\r\n'.join(k+': '+v for k,v in hdr.items())+'\r\n\r\n').encode())
            return api.Handler.serve(SimpleNamespace(path='/_nas/list',command='POST',headers=headers,rfile=io.BytesIO(body),reply=lambda d: d))
        self.assertEqual(go()['items'],[])
        hdr.pop('X-Lampa-Vault')
        self.assertRaises(b.Issue,go)
        hdr['X-Lampa-NAS']='1'
        self.assertRaises(b.Issue,go)
        hdr['X-Lampa-Vault']='1'
        hdr['Origin']='http://other'
        self.assertRaises(b.Issue,go)

    def test_preview_and_play(self):
        import threading
        self.zidoo_files()
        b.dispatch('season',dict(hash=h,season=2))
        save=dict(hash=h,id=0,rev=0,action='save',time=702,duration=1370,percent=51)
        b.dispatch('progress', save)
        old=b.dispatch('files',dict(hash=h))
        def server(handler):
            srv=api.ThreadingHTTPServer(('127.0.0.1',0),handler)
            self.addCleanup(srv.server_close)
            threading.Thread(target=srv.serve_forever,args=(.02,),daemon=True).start()
            self.addCleanup(srv.shutdown)
            return '127.0.0.1:'+str(srv.server_port)
        target=server(api.Handler)
        def request(path,payload=None,origin=b.LAMPA_ORIGIN,method=None):
            conn=b.http.client.HTTPConnection(target,timeout=3)
            try:
                headers={'Host':b.WEB_HOST,'Origin':origin,'X-Lampa-Vault':'1','Content-Type':'application/json'}
                conn.request(method or ('GET' if payload is None else 'POST'),path,
                             None if payload is None else json.dumps(payload),headers)
                with conn.getresponse() as r:
                    return r.status,r.read(),r.headers
            finally:
                conn.close()
        def post(route,**kw):
            code,raw,_=request('/_nas/'+route,kw)
            self.assertEqual(code,200,raw)
            return json.loads(raw)
        with patch.multiple(b,PREVIEW=True,ORIGINS={b.LAMPA_ORIGIN,'http://client.test'}):
            status,js,headers=request('/lampa-vault.js')
            self.assertEqual(status,200)
            self.assertIn(b'"preview":true',js)
            self.assertNotIn(b'NAS_V2_CONFIG',js)
            self.assertEqual(headers['Cache-Control'],'no-store')
            self.assertEqual(request('/_nas/list',origin='http://untrusted.test',method='OPTIONS')[0],403)
            status,_,headers=request('/_nas/list',origin='http://client.test',method='OPTIONS')
            self.assertEqual(status,204)
            self.assertEqual(headers['Access-Control-Allow-Origin'],'http://client.test')
            self.assertEqual(request('/_nas/list',{},origin='null')[0],400)
            for route in ['add','review','choose','delete','discard','nnm-check','parser']:
                self.assertEqual(request('/_nas/'+route,{'hash':h})[0],400)
            self.assertEqual(post('status')['catalog'],'qBittorrent')
            t=post('list')['items'][0]
            self.assertEqual(t['history']['0']['time'],702)
            self.assertEqual(t['season'],2)
            with patch.object(b,'KEY',b'separate-v2'):
                details=post('files',hash=h)
                url=details['files'][0]['url']
                self.assertNotEqual(url,old['files'][0]['url'])
                self.assertEqual(request(old['files'][0]['url'])[0],400)
                status,_,headers=request(url,method='HEAD')
                self.assertEqual(status,200)
                self.assertTrue(headers['X-Accel-Redirect'].startswith('/_nas_file/'+h+'/'))
                post('progress',**dict(save,rev=t['history']['0']['rev'],time=730))
                post('season',hash=h,season=1)
                b.init_history()
                t=post('list')['items'][0]
                self.assertEqual(t['history']['0']['time'],730)
                self.assertEqual(t['season'],1)

    def test_no_idle_traffic(self):
        with patch.object(b,'ZIDOO_WAKE') as wake,patch.object(b,'zidoo_status',return_value={'status':806}) as status:
            wake.wait.side_effect=[KeyboardInterrupt]
            self.assertRaises(KeyboardInterrupt,b.zidoo_worker,'10.0.0.5')
            status.assert_not_called()
            wake.wait.assert_called_once_with(None)
            wake.wait.reset_mock()
            wake.wait.side_effect=[True,False,KeyboardInterrupt]
            self.assertRaises(KeyboardInterrupt,b.zidoo_worker,'10.0.0.5')
            self.assertEqual([x.args[0] for x in wake.wait.call_args_list],[None,b.INTERVAL,None])

    def test_no_retry_storm(self):
        with patch.object(b,'ZIDOO_WAKE') as wake,patch.object(b,'zidoo_status',side_effect=TimeoutError),patch.object(b,'INTERVAL',10):
            wake.wait.side_effect=[True,False,False,False,KeyboardInterrupt]
            self.assertRaises(KeyboardInterrupt,b.zidoo_worker,'10.0.0.5')
            self.assertEqual([x.args[0] for x in wake.wait.call_args_list],[None,20,40,80,None])

    def test_preview_qbt_guard(self):
        with patch.object(b,'PREVIEW',True):
            self.assertRaises(b.Issue,b.Client("fixture", b.PASSWORD, b.PREVIEW).request,'torrents/delete',dict(hashes=h))
            for route in ('add','discard','choose','review','delete','resume'):
                self.assertRaises(b.Issue,b.dispatch,route,{})

if __name__=='__main__':
    launch()
    unittest.main()

"""Exercise both nginx servers in a private Docker network with no published ports."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

# This HTTP fixture runs on the isolated Compose network only.
MOCK = """
import json,threading
from urllib.parse import parse_qs
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
class Handler(BaseHTTPRequestHandler):
    resumed=False
    selected=5
    stage='queuedUP'
    def log_message(self,*args): pass
    def do_GET(self):
        if self.server.server_port==9118:
            body=b'/* script */' if self.path.endswith('.js') else b'<html><body>Lampa</body></html>'
        elif self.path=='/api/v2/app/version':
            body=b'v5.0.0'
        elif self.path.startswith('/api/v2/torrents/info?'):
            h='ba'*20
            rows=[dict(hash=h,category='lampa',tags='lampa-nas-v1,ln-tv-123',
                       save_path='/data/torrents/lampa/'+h,name='Demo',state='uploading',size=10,progress=1,dlspeed=0),
                  dict(hash='ca'*20,infohash_v1='ca'*20,category='lampa',tags='lampa-nas-v1,ln-tv-124',
                       save_path='/data/torrents/lampa/'+'ca'*20,name='Retry',
                       state='downloading' if Handler.resumed else 'error',
                       error='No space left on device',size=20,progress=0.25,dlspeed=0)]
            active=Handler.stage=='downloading'
            rows.append(dict(hash='da'*20,category='lampa',tags='lampa-nas-v1,ln-tv-125',
                       save_path='/data/torrents/lampa/'+'da'*20,name='Selection',state=Handler.stage,
                       size=800 if active else 500,progress=0.7 if active else 1,dlspeed=60 if active else 0))
            if 'hashes=' in self.path:
                rows=[r for r in rows if self.path.endswith(r['hash'])]
            body=json.dumps(rows).encode()
        elif self.path=='/api/v2/torrents/properties?hash='+'ca'*20:
            body=json.dumps(dict(private=False)).encode()
        elif self.path=='/api/v2/torrents/files?hash='+'ca'*20:
            body=json.dumps([dict(index=5,priority=1,progress=.25,size=20,name='S02E01.mkv')]).encode()
        elif self.path=='/api/v2/torrents/files?hash='+'da'*20:
            body=json.dumps([dict(index=i,priority=int(i<Handler.selected),size=100,name='S01E%02d.mkv'%(i+1),
                         progress=1 if i<5 else .2 if i<8 and Handler.stage=='downloading' else 0)
                         for i in range(10)]).encode()
        elif self.path.startswith('/api/v2/torrents/files?'):
            body=json.dumps([dict(index=0,priority=1,progress=1,size=10,name='demo.mp4')]).encode()
        else:
            return self.send_error(404)
        self.send_response(200)
        self.end_headers()
        self.wfile.write(body)
    def do_POST(self):
        args=parse_qs(self.rfile.read(int(self.headers['Content-Length'])).decode())
        if self.path=='/api/v2/torrents/filePrio':
            if args!={'hash':['da'*20],'id':['5|6|7'],'priority':['1']}:return self.send_error(400)
            Handler.selected=8
        elif self.path=='/api/v2/torrents/stop':
            if args!={'hashes':['da'*20]} or Handler.stage!='queuedUP' or Handler.selected!=8:return self.send_error(400)
            Handler.stage='stoppedUP'
        elif self.path=='/api/v2/torrents/start':
            if args=={'hashes':['ca'*20]}:Handler.resumed=True
            elif args=={'hashes':['da'*20]} and Handler.stage=='stoppedUP':Handler.stage='downloading'
            else:return self.send_error(400)
        elif self.path!='/api/v2/auth/login':return self.send_error(403)
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'Ok.')
q=ThreadingHTTPServer(('0.0.0.0',8080),Handler)
threading.Thread(target=q.serve_forever,daemon=True).start()
ThreadingHTTPServer(('0.0.0.0',9118),Handler).serve_forever()
"""

SEED = """
import os,sqlite3,downloads as b
b.init_history()
h='ba'*20
with sqlite3.connect(b.DB) as db:
    db.execute('INSERT INTO progress VALUES(17,?,0,301,1440,21)',(h,))
    db.execute('INSERT INTO seasons VALUES(?,3)',(h,))
(b.ROOT/h).mkdir()
(b.ROOT/h/'demo.mp4').write_bytes(b'0123456789')
os.execlp('python','python','-B','-u','start.py')
"""

PROBE = """
import http.client,json,os,time
origin=os.environ['EXTRA_ORIGINS']
def request(path,method='GET',body=None,**extra):
    c=http.client.HTTPConnection('127.0.0.1',9121,timeout=4)
    headers={'Host':os.environ['NAS_HOST'],'Origin':origin,'X-Lampa-Vault':'1','Content-Type':'application/json'}
    headers.update(extra)
    c.request(method,path,json.dumps(body) if body is not None else None,headers)
    with c.getresponse() as r:
        data=r.read()
        if r.status in (200,204,206):
            assert r.getheader('Access-Control-Allow-Origin')==origin
        return r.status,data,r.getheader('Content-Range')
for _ in range(60):
    try:
        if request('/_nas/health')[0]==200: break
    except OSError: pass
    time.sleep(.1)
assert request('/')[0]==404
assert request('/_nas/list','OPTIONS')[0]==204
assert request('/_nas/list','OPTIONS',Origin='http://untrusted.test')[0]==403
status,js,_=request('/lampa-vault.js')
assert status==200 and origin.encode() in js and os.environ['NAS_HOST'].encode() in js
assert json.loads(request('/_nas/health')[1])['home_sync']
body=dict(since=0,changes=[dict(key='book:33',at=5,value=dict(title='Demo',source='tmdb'))])
assert request('/_nas/sync','POST',body,Origin='http://untrusted.test')[0]!=200
assert request('/_nas/sync','POST',body)[0]==200
assert json.loads(request('/_nas/sync','POST',dict(since=0,changes=[]))[1])['items'][0][1]['id']==33
status,raw,_=request('/_nas/list','POST',{})
assert status==200, status
task,retry,seed=json.loads(raw)['items']
assert seed['state']=='queuedUP' and 'selectionStuck' not in seed
body=dict(hash=seed['hash'],ids=[5,6,7])
assert request('/_nas/choose','POST',body,Origin='http://untrusted.test')[0] in (400,403)
status,raw,_=request('/_nas/choose','POST',body)
assert status==200 and json.loads(raw)['state']=='downloading',raw
selection=json.loads(request('/_nas/files','POST',dict(hash=seed['hash']))[1])
assert [f['priority'] for f in selection['files']]==[1]*8+[0]*2
assert [f['progress'] for f in selection['files']]==[1]*5+[.2]*3+[0]*2
assert json.loads(request('/_nas/list','POST',dict(scope=''))[1])['pendingBytes']==240
assert retry['failure']=='space'
target=dict(hash=retry['hash'])
assert request('/_nas/resume','POST',target,Origin='http://untrusted.test')[0]!=200
assert request('/_nas/resume','POST',target)[0]==200
assert request('/_nas/resume','POST',target)[0]==400
updated,=json.loads(request('/_nas/list','POST',dict(scope='ln-tv-124'))[1])['items']
assert updated['state']=='downloading' and not updated['failure'] and 'history' not in updated
pending=json.loads(request('/_nas/files','POST',target)[1])['files'][0]
assert pending['online'] and not pending['url']
opening=dict(target,key=retry['key'],id=5,session=317,name=pending['name'],size=pending['size'])
assert request('/_nas/online','POST',opening,Origin='http://untrusted.test')[0]!=200
status,raw,_=request('/_nas/online','POST',opening)
assert status==200
proof=json.loads(raw)['proof']
point=dict(target,id=5,rev=0,action='save',time=760,duration=1500,percent=51)
assert request('/_nas/progress','POST',point)[0]==400
point['report']=dict(session=317,source='handler',episode=1,online=proof)
assert request('/_nas/progress','POST',point)[0]==200
detail=json.loads(request('/_nas/files','POST',target)[1])
assert detail['history']['5']['time']==760 and not detail['files'][0]['url']
assert task['season']==3 and task['history']['0']['time']==301
status,raw,_=request('/_nas/files','POST',dict(hash=task['hash']))
assert status==200
stream=json.loads(raw)['files'][0]['url']
assert request(stream,Range='bytes=3-5')==(206,b'345','bytes 3-5/10')
assert request('/_nas_file/'+task['hash']+'/demo.mp4')[0]==404
"""

def main():
    stack=Path('fixtures/lampac.yml').read_text()
    image='lampa-vault-test:'+Path('VERSION').read_text().strip()
    # Keep the Compose escaping and nginx entrypoint, omit host bindings.
    proxy=stack[stack.index('  lampa-web:'):stack.index('  lampa-vault:')]
    proxy=proxy[:proxy.index('    ports:')]+proxy[proxy.index('    read_only:'):]
    proxy=proxy.replace('restart: unless-stopped','restart: "no"')
    cmd=['docker','compose','-p','lncheck'+uuid.uuid4().hex[:12]]
    cfg=subprocess.check_output(cmd+['-f','fixtures/lampac.yml','config','--format','json'],
                                env=dict(os.environ,QBT_USER='fixture',QBT_PASSWORD='fixture',LAMPA_ZIDOO_HOST=''))
    env=json.loads(cfg)['services']['lampa-vault']['environment']
    env.pop('NAS_CARDS')
    nas=dict(image=image,read_only=True,cap_drop=['ALL'],environment=env,
             tmpfs=[p+':uid=1000,gid=1000,mode=0700' for p in ('/state','/tmp','/data/torrents/lampa')],
             entrypoint=['python','-B','-c',SEED])
    lampac=dict(image=image,read_only=True,cap_drop=['ALL'],entrypoint=['python','-B','-c',MOCK],
                networks=dict(default=dict(aliases=['qbittorrent'])))
    with tempfile.TemporaryDirectory() as folder:
        path=Path(folder)/'split.yml'
        path.write_text('services:\n'+proxy+'  lampac: '+json.dumps(lampac)+'\n  lampa-vault: '+json.dumps(nas)+
                        '\nnetworks:\n  default:\n    internal: true\n')
        cmd+=['-f',str(path)]
        def run(*args,check=True):
            result=subprocess.run(cmd+list(args),capture_output=True,text=True,timeout=50)
            if check and result.returncode:
                raise RuntimeError(result.stderr[-800:])
            return result
        def page(path='/'):
            return run('exec','-T','lampa-web','wget','-qO-','--header','Host: '+env['EXTRA_ORIGINS'][7:],
                       'http://127.0.0.1:9118'+path).stdout
        try:
            run('up','--pull','missing','-d')
            run('exec','-T','lampa-vault','python','-B','-c',PROBE)
            assert page()=='<html><body>Lampa</body></html>'
            setting='s.account_use = s.account_sync = false'
            init=page('/lampainit.js')
            assert init.startswith('/* script */') and init.count(setting)==1
            for path in ('/app.min.js','/lampa-main/app.min.js'):
                app=page(path)
                assert app.endswith('/* script */') and app.count(setting)==1
            assert page('/other.js')=='/* script */'
            run('stop','-t','2','lampa-vault')
            assert page()=='<html><body>Lampa</body></html>'
            print('PASS isolated Docker 9118 + 9121, mock qBittorrent selection 6-8, cross-origin API, online history, SQLite, HTTP 206, Lampa stays up without NAS')
        except Exception:
            print(run('logs','--tail','12',check=False).stdout[-1100:])
            raise
        finally:
            run('down','--timeout','2')

if __name__=='__main__':
    main()

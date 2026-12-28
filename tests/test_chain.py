"""HTTP and SQLite integration for web, ViMu and Zidoo. Loopback only."""
import os
import subprocess
import tempfile
import threading
from pathlib import Path
from unittest.mock import patch
from urllib.parse import unquote
import backend as api
import downloads as b

def main():
    key='ba'*20
    client='http://client.test'
    base='/mnt/smb/mock#data/torrents/lampa'
    def file(i):
        return f'S01E{i+1:02}.mkv'
    def path(i):
        return base+'/'+key+'/'+file(i)
    def point(i,ms):
        return dict(status=200,video=dict(path=path(i),status=1,currentPosition=ms,duration=1440000))
    def watched(track,i,ms):
        with patch('zidoo.monotonic',side_effect=[0,10,20,30]):
            for offset in (30,20,10,0):
                track.observe(point(i,ms-offset*1000))
    def catalog(route):
        if route.startswith('info?'):
            return [dict(name='Demo',hash=key,size=144,progress=1,state='uploading',dlspeed=0,
                         tags=b.TAG+',ln-tv-123',category=b.CAT,save_path=str(root/key))]
        assert route=='files?hash='+key
        return [dict(index=i,priority=1,progress=1,name=file(i),size=6) for i in reversed(range(24))]
    commands=[]
    status=point(5,0)
    def zidoo(host,route):
        assert host=='10.0.0.5'
        commands.append(unquote(route))
        if route.endswith('getPlayStatus'):
            if len(commands)>2:
                # Poll before saving a ViMu or web exit with an older revision.
                assert status==point(5,310000) and b.history(key)['5']['time']==310
            return status
        return {'status':200}
    # Drive real tracker observations between client requests, without timing sleeps.
    class FixtureHandler(api.Handler):
        def do_GET(self):
            nonlocal status
            if self.path=='/fixture/playing':
                assert b.history(key)['5']['time']==301
                status=point(5,310000)
                watched(tracker,5,310000)
                assert b.history(key)['5']['time']==310
            elif self.path=='/fixture/progress':
                status=point(5,480000)
                tracker.observe(status)
            elif self.path=='/fixture/closed':
                status=dict(status=806)
                tracker.observe(status)
                tracker.observe(status)
                assert b.history(key)['5']['time']==480
            else:
                return super().do_GET()
            self.reply(dict(ok=True))
    with tempfile.TemporaryDirectory() as tmp,api.ThreadingHTTPServer(('127.0.0.1',0),FixtureHandler) as http:
        host='127.0.0.1:'+str(http.server_port)
        root=Path(tmp).resolve()
        (root/key).mkdir()
        for i in range(24):
            (root/key/file(i)).write_bytes(b'123456')
        with patch.multiple(b,PREVIEW=True,ROOT=root,DB=root/'v2.sqlite3',
                WEB_HOST=host,LAMPA_ORIGIN='http://'+host,ORIGINS={client,'http://'+host},
                ZIDOO_HOST='10.0.0.5',ZIDOO_SMB_ROOT=base,ZIDOO_STATE='idle',zidoo_request=zidoo,
                ACTIVE_TRACKER=None,q=catalog):
            b.init_history()
            tracker=b.ACTIVE_TRACKER=b.new_tracker()
            threading.Thread(target=http.serve_forever,args=(.01,),daemon=True).start()
            try:
                subprocess.run(['node','test_chain.js','http://'+host,client,key],check=True,timeout=12,
                               env=dict(os.environ,NO_PROXY='127.0.0.1'))
            finally:
                http.shutdown()
            assert commands==['/ZidooFileControl/openFile?path='+path(5)+'&videoplaymode=0',
                              '/ZidooVideoPlay/getPlayStatus','/ZidooVideoPlay/seekTo?positon=301000',
                              '/ZidooVideoPlay/getPlayStatus','/ZidooVideoPlay/getPlayStatus'],commands
            print('PASS simultaneous E06, ViMu exit at 16:35 -> SMB poll -> Zidoo exit at 08:00')
            saved=b.history(key)
            assert set(saved)=={'5','6'}
            assert saved['5']['time']==saved['5']['duration']==1440 and saved['5']['percent']==100
            assert saved['6']['time']==73 and saved['6']['rev']>saved['5']['rev']
            print('PASS web stream authorization, resume, rewind, Android exits and E06 -> E07 callbacks')
            watch=b.new_tracker()
            # Use two untouched files so the web completion cannot mask a failed SMB save.
            watched(watch,7,1439000)
            watched(watch,8,702000)
            assert b.history(key)['7']['percent']==100
            assert b.history(key)['8']['time']==702
            print('PASS 24 episodes, Xiaomi -> Zidoo SMB resume, SMB E08 -> E09 at 11:42')

if __name__=='__main__':
    main()

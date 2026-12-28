"""SMB player commands and tracking across auto-advance, HTTP playback, pause and exit."""
import http.client
import json
import time
from time import monotonic
from urllib.parse import quote

from errors import Issue, check


def zidoo_request(host, route):
    conn = http.client.HTTPConnection(host, 9529, timeout=2)
    try:
        conn.request('GET', route)
        reply = conn.getresponse()
        check(reply.status == 200)
        body = reply.read(65537)
        check(len(body) <= 65536)
        data = json.loads(body)
        check(isinstance(data, dict) and data.get('status') in (200, 806))
        return data
    finally:
        conn.close()


def open_smb(host, path, request, status):
    route = '/ZidooFileControl/openFile?path=' + quote(path,safe='') + '&videoplaymode=0'
    check(request(host,route)['status']==200, 'Zidoo не открыла файл по SMB')
    # The previous episode may remain visible for several polls.
    for _ in range(10):
        time.sleep(0.7)
        try:
            data = status(host)
        except (OSError, http.client.HTTPException):
            continue
        v = data.get('video') or {}
        if (data['status']==200 and v.get('path')==path and v.get('status')==1
                and (v.get('duration') or 0)>0):
            return v
    raise Issue('Запуск не подтверждён. Проверьте папку SMB на Zidoo')


def seek_smb(host, v, saved, restart, request):
    pos = 0 if restart or saved.get('percent',0)>=90 else saved.get('time',0)*1000
    if ((saved or restart) and 0<=pos<v['duration']
            and abs(v.get('currentPosition',0)-pos)>3000):
        # The spelling "positon" is required by the Zidoo API.
        route = '/ZidooVideoPlay/seekTo?positon=' + str(pos)
        check(request(host,route)['status']==200, 'Zidoo не приняла перемотку')


class Tracker:
    """One SMB/HTTP player. All live access is serialized by ZIDOO_CONTROL."""
    def __init__(self, lock, smb_root, point, history, checkpoint, save, interval=10):
        self.lock, self.smb_root = lock, smb_root
        self.point, self.history = point, history
        self.checkpoint, self.save = checkpoint, save
        self.max_gap = interval * 1.5 + 2
        self.clear()

    def clear(self):
        self.smb = self.key = self.last = self.name = None
        self.paused_rev = None
        self.rev = 0

    def begin(self, key, path, old, *, replay=False):
        self.key = key
        self.paused_rev = None
        self.rev = old.get('rev', 0)
        self.active_rev = self.rev
        self.written_rev = None
        self.replay = replay or old.get('percent',0) >= 90
        self.sample = None
        self.watched = 0
        self.last = None
        self.name = path[len(self.smb_root+'/'+key[0]+'/'):] if path.startswith('/mnt/smb/') else None

    def qualified(self, seconds, duration, playing):
        # A first sample at 40:00 is just a location. Count only observed
        # playback between polls. Seeking must not buy minutes of watch time.
        if self.watched >= 30:
            return True
        now = monotonic()
        if self.sample:
            stamp, position, length = self.sample
            elapsed, advance = now-stamp, seconds-position
            if duration == length and 0 < elapsed <= self.max_gap and 0 < advance <= elapsed*2+1:
                self.watched += min(elapsed, advance)
        self.sample = (now, seconds, duration) if playing else None
        return self.watched >= 30

    def store(self, final=False):
        # Caller holds LOCK. After a ViMu return, keep sampling locally
        # without replacing that return until Zidoo really leaves the file.
        h, i = self.key
        seconds, duration = self.last
        rev, state = self.checkpoint(h, i, self.last, self.rev, self.paused_rev, final)
        # A concurrent player may already own the latest checkpoint. Remember
        # the revision observed while *playing*, not the one found at pause.
        self.active_rev = rev
        if state:
            return state
        saved = self.save(h, dict(id=i, rev=rev, time=seconds, duration=duration,
                                percent=0, action='save', zidooRev=self.written_rev), self.name)
        if saved['rev'] > rev:
            self.written_rev = saved['rev']
        self.active_rev = self.rev = saved['rev']
        return 'tracking'

    def finish(self):
        if self.last:
            with self.lock:
                self.store(final=True)
        self.clear()

    def observe(self, data):
        point = self.point(data, self.smb)
        if point is None:
            self.finish()
            return 'idle'
        key, seconds, duration, playing = point
        path = data['video']['path']
        if self.key and self.key != key:
            self.finish()
        self.smb = (path,key) if path.startswith('/mnt/smb/') else None
        with self.lock:
            if self.key is None:
                self.begin(key,path,self.history(key[0]).get(str(key[1]), {}))
            if self.replay or not self.qualified(seconds, duration, playing):
                return 'waiting'
            if not playing and self.paused_rev is None:
                # A pause discovered at startup has no preceding live sample.
                # Never save that stale picture over a different player's exit.
                if (self.smb and self.active_rev == self.rev and seconds >= 5 and
                        (self.last is None or duration == self.last[1])
                        and self.history(key[0]).get(str(key[1]), {}).get('rev',0) == self.rev
                        and data['video'].get('status') == 0):
                    self.last = (seconds,duration)
                    self.store()
                self.paused_rev = self.active_rev
            if not playing or seconds < 5:
                return 'waiting'
            self.paused_rev = None
            self.last = (seconds, duration)
            return self.store()

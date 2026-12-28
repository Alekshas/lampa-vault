"""One Infuse launch authorizes a single exit for one existing Vault file."""
from collections import OrderedDict
from hashlib import sha256
import json
import re
import secrets
from time import monotonic, time_ns
from urllib.parse import parse_qs, quote, unquote, urlsplit

import downloads as vault
import history
from errors import check
import media_duration


RETURN = re.compile(r'/_nas/infuse/([A-Za-z0-9_-]{32})')
TTL = 12 * 3600
# Both handlers hold vault.LOCK. No signed video URLs in the database or logs.
sessions = OrderedDict()


def fingerprint(url):
    return sha256(url.encode()).digest()


def profile_launch(d):
    # Native Lampa torrents have a Timeline key, not a qBittorrent file ID.
    timeline, item = d['timeline'], d['item']
    check(isinstance(timeline, str) and re.fullmatch('[1-9][0-9]{0,13}', timeline))
    check(isinstance(item, dict) and isinstance(item.get('card'), str))
    match = re.fullmatch(r'(movie|tv)_([1-9][0-9]{0,13})', item['card'])
    check(match)
    if match[1] == 'tv':
        check(set(item) == {'card','season','episode'} and
              type(item['season']) is int and 0 <= item['season'] <= 9999 and
              type(item['episode']) is int and 1 <= item['episode'] <= 9999)
    else:
        check(set(item) == {'card'})
    key = 'time:' + timeline
    rev, point = history.home_point(vault.DB, key)
    check(all(k not in point or point[k] == item.get(k) for k in ('card','season','episode')))
    at = time_ns() // 1_000_000
    changes = []
    if d.get('history'):
        card = json.loads(history.home_payload('history', match[2], d['history'], at))
        check(history.home_media(card) == match[1])
        changes.append(dict(key='history:'+match[2]+':'+match[1], value=card, at=at))
    return dict(timeline=key, item=item, changes=changes, at=at, rev=rev,
                position=point.get('time',0), duration=point.get('duration',0),
                replay=point.get('percent',0) >= 90)


def file_launch(d):
    h, i, rev, url = d['hash'], d['id'], d['rev'], d['url']
    check(type(i) is int and i >= 0 and type(rev) is int and rev >= 0)
    point = vault.history(h).get(str(i), {})
    check(rev == point.get('rev', 0), 'Позиция уже изменилась. Откройте карточку заново.')
    replay = point.get('percent', 0) >= 90 or d.get('replay') is True
    position = point.get('time', 0)
    duration = point.get('duration', 0)
    name = None
    online = d.get('online')
    if online is not None:
        # Never fetch a client-supplied URL. The normal progress endpoint
        # verifies the grant against the file, including archived releases.
        check(isinstance(online, dict) and vault.online_enabled())
        vault.playback_tag(online)
        check(isinstance(online.get('proof'), str) and re.fullmatch('[a-f0-9]{64}', online['proof']))
        report = dict(session=online['session'], online=online['proof'])
        if not point and 'hint' in d:
            hint = d['hint']
            check(type(hint) is int and 0 < hint <= 604800)
            position = hint
    else:
        check(url.startswith(vault.LAMPA_ORIGIN + '/'))
        match = vault.PLAY_PATH.fullmatch(url[len(vault.LAMPA_ORIGIN):])
        check(match and match[1] == h and int(match[2]) == i)
        path = vault.stream_path(h, i, match[3])
        name = str(path)
        check(url.endswith('/' + quote(path.name)))
        if not duration:
            duration = media_duration.seconds(vault.ROOT / h / path)
        report = dict(session=secrets.randbelow(10**9))
    return dict(name=name, position=position, duration=duration, replay=replay,
                hash=h, id=i, rev=rev, report=dict(report, source='view', retry=True))


def start(d):
    h, url = d['hash'], d['url']
    check(isinstance(h, str) and re.fullmatch('[a-f0-9]{40}', h))
    check(isinstance(url, str) and 0 < len(url) <= 4096)
    if 'timeline' in d or 'online' in d:
        stream = urlsplit(url)
        check(stream.scheme in ('http', 'https') and stream.hostname and stream.username is None and
              re.fullmatch('link='+h+r'&index=[0-9]+&play', stream.query.lower()))
    entry = profile_launch(d) if 'timeline' in d else file_launch(d)
    if d.get('restart') is True or entry['replay']:
        entry['position'] = 0
    now = monotonic()
    while sessions and (len(sessions) >= 128 or now - next(iter(sessions.values()))['start'] >= TTL):
        sessions.popitem(last=False)
    token = secrets.token_urlsafe(24)
    # Infuse may return the display spelling of a non-ASCII filename.
    sessions[token] = dict(entry, start=now, urls={fingerprint(url), fingerprint(unquote(url))})
    return dict(ok=True, position=entry['position'], callback=vault.LAMPA_ORIGIN+'/_nas/infuse/'+token)


def finish(token, query):
    session = sessions.get(token)
    if not session or monotonic() - session['start'] >= TTL:
        sessions.pop(token, None)
        return 'expired'
    params = parse_qs(query, keep_blank_values=True, max_num_fields=12)
    if 'errorCode' in params or 'failedUrl' in params:
        del sessions[token]
        return 'error'
    urls, times = params.get('lastPlayedUrl', []), params.get('position', [])
    check(len(urls) == len(times) == 1 and re.fullmatch(r'[0-9]{1,6}(?:\.[0-9]+)?', times[0]))
    # Some clients leave an already escaped path in the outer query.
    raw = re.fullmatch(r'lastPlayedUrl=(.*)&position=[0-9.]+|position=[0-9.]+&lastPlayedUrl=(.*)', query)
    check(fingerprint(urls[0]) in session['urls'] or
          (raw and fingerprint(raw[1] or raw[2] or '') in session['urls']))
    seconds = int(float(times[0]))
    length = session['duration']
    check(seconds <= 604800 and (not length or seconds <= length + 1))
    del sessions[token]
    if length:
        seconds = min(seconds, length)
    if (session['replay'] or monotonic() - session['start'] < 30 or
            not seconds or seconds == session['position']):
        return 'unchanged'
    if 'timeline' in session:
        pct = max(1, round(100 * seconds / length)) if length else 0
        point = dict(session['item'], time=seconds, duration=length, percent=pct)
        key = session['timeline']
        changes = [dict(key=key, value=point, at=session['at'])] + session['changes']
        history.home_sync(vault.DB, dict(since=0, changes=changes, typed=True),
                          expected_point=(key, session['rev']))
        return 'saved'
    # retry=True requires the exact original revision in the SQLite transaction.
    data = dict(hash=session['hash'], id=session['id'], rev=session['rev'],
                report=session['report'], action='save', time=seconds, duration=length, percent=0)
    if session['name'] is not None:
        task = vault.get(data['hash'])
        check(task)
        vault.progress(task, data, expected_name=session['name'])
    else:
        vault.dispatch('progress', data)
    return 'saved'

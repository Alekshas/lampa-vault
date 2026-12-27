"""Process settings shared by the launcher and HTTP server. No network or database access."""
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

DB = Path('/state/history-v2.sqlite3')
WEB_HOST = os.getenv('NAS_HOST','localhost:9121')
LAMPA_ORIGIN = 'http://' + WEB_HOST


def binary_setting(name, default):
    value = os.getenv(name, default)
    if value not in ('0','1'):
        raise ValueError(name + (' (NAS_PREVIEW)' if name=='PREVIEW' else '') + ' must be exactly 0 or 1')
    return value == '1'

PREVIEW = binary_setting('PREVIEW','1')
REQUIRE_HISTORY = binary_setting('REQUIRE_HISTORY','0')
# Keep the two separate origins of installed beta.23 stacks on an image-only update.
page = os.getenv('LAMPA_URL','').strip()
legacy = os.getenv('EXTRA_ORIGINS','').strip()
legacy_sync = os.getenv('LAMPA_SYNC_ORIGIN','').strip()
if (page and (legacy or legacy_sync)) or ('LAMPA_SYNC' in os.environ and legacy_sync):
    raise ValueError('Use LAMPA_URL with LAMPA_SYNC or the previous origin settings')
ORIGINS = {LAMPA_ORIGIN, page} if page else {LAMPA_ORIGIN} | {s.strip() for s in legacy.split(',') if s.strip()}
for allowed in ORIGINS:
    if (not re.fullmatch(r'https?://[A-Za-z0-9.-]+(?::[0-9]{1,5})?',allowed)
            or not urlsplit(allowed).hostname or urlsplit(allowed).port == 0):
        raise ValueError('Invalid NAS_HOST or Lampa origin')
sync = os.getenv('LAMPA_SYNC','false').lower()
if sync not in ('true','false','1','0') or (sync in ('1','true') and not page):
    raise ValueError('LAMPA_SYNC must be true or false and requires LAMPA_URL when enabled')
SYNC_ORIGIN = page if sync in ('1','true') else legacy_sync
if PREVIEW:
    SYNC_ORIGIN = ''
if SYNC_ORIGIN and SYNC_ORIGIN not in ORIGINS:
    raise ValueError('LAMPA_SYNC_ORIGIN must be an allowed Lampa origin')


def torrserver_config(value):
    # This address is public in the plugin. Never include logins or query
    # strings, never make server-side requests, and keep NAS available on typos.
    value = value.strip()
    if not value:
        return 'lampa', ''
    if value.lower() == 'off':
        return 'off', ''
    if len(value) <= 512 and re.fullmatch(
            r'https?://[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:/[A-Za-z0-9_~.-]+)*/?', value):
        try:
            url = urlsplit(value)
            if (url.port != 0 and url.hostname and all(re.fullmatch(
                    r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label) for label in url.hostname.split('.'))
                    and not {'.', '..'}.intersection(url.path.split('/'))):
                return 'custom', value.rstrip('/')
        except ValueError:
            pass
    return 'invalid', ''

TORRSERVER_MODE, TORRSERVER_URL = torrserver_config(os.getenv('TORRSERVER_URL', ''))

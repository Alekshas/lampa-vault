"""Process settings shared by the launcher and HTTP server. No network or database access."""
import os
import re
from ipaddress import IPv4Address
from pathlib import Path
from urllib.parse import urlsplit

DB = Path('/state/history-v2.sqlite3')
WEB_HOST = os.getenv('NAS_HOST','localhost:9121')
if 'NAS_IP' in os.environ:
    if 'NAS_HOST' in os.environ:
        raise ValueError('Use either NAS_IP or NAS_HOST')
    WEB_HOST = f"{IPv4Address(os.environ['NAS_IP'])}:9121"
LAMPA_ORIGIN = 'http://' + WEB_HOST


def binary_setting(name, default):
    value = os.getenv(name, default)
    if value not in ('0','1'):
        raise ValueError(name + (' (NAS_PREVIEW)' if name=='PREVIEW' else '') + ' must be exactly 0 or 1')
    return value == '1'


def flag(name, default='false'):
    value = os.getenv(name, default).lower()
    if value not in ('true','false','1','0'):
        raise ValueError(name + ' must be true, false, 1 or 0')
    return value in ('true','1')


# PREVIEW is retained on the wire and in installed Compose files.
# Only the old preview switch also disables profile sync.
explicit_downloads = bool(os.getenv('ALLOW_DOWNLOADS'))
if sum((explicit_downloads, 'PREVIEW' in os.environ, bool(os.getenv('NAS_PREVIEW')))) > 1:
    raise ValueError('Set only one of ALLOW_DOWNLOADS, NAS_PREVIEW or PREVIEW')
old_preview = 'NAS_PREVIEW' if os.getenv('NAS_PREVIEW') else 'PREVIEW'
PREVIEW = not flag('ALLOW_DOWNLOADS') if explicit_downloads else binary_setting(old_preview,'1')
REQUIRE_HISTORY = flag('REQUIRE_HISTORY')
# Keep the two separate origins of installed beta.23 stacks on an image-only update.
page = os.getenv('LAMPA_URL','').strip()
legacy = os.getenv('EXTRA_ORIGINS','').strip()
legacy_sync = os.getenv('LAMPA_SYNC_ORIGIN','').strip()
if flag('HOME_PROXY'):
    address, _, port = WEB_HOST.partition(':')
    local_page = f'http://{IPv4Address(address)}:9118'
    if port != '9121' or (page and page != local_page):
        raise ValueError('HOME_PROXY requires Vault on 9121 and Lampa on 9118 at the same IPv4 address')
    if not (legacy or legacy_sync):
        page = local_page
if (page and (legacy or legacy_sync)) or ('LAMPA_SYNC' in os.environ and legacy_sync):
    raise ValueError('Use LAMPA_URL with LAMPA_SYNC or the previous origin settings')
ORIGINS = {LAMPA_ORIGIN, page} if page else {LAMPA_ORIGIN} | {s.strip() for s in legacy.split(',') if s.strip()}
for allowed in ORIGINS:
    if (not re.fullmatch(r'https?://[A-Za-z0-9.-]+(?::[0-9]{1,5})?',allowed)
            or not urlsplit(allowed).hostname or urlsplit(allowed).port == 0):
        raise ValueError('Invalid NAS_HOST or Lampa origin')
sync = flag('LAMPA_SYNC')
if sync and not page:
    raise ValueError('LAMPA_SYNC requires LAMPA_URL or HOME_PROXY')
SYNC_ORIGIN = page if sync else legacy_sync
if PREVIEW and not explicit_downloads:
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

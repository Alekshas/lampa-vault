"""Optional single-address nginx exception for a Docker bridge gateway."""
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
import re
import sys


def gateway_address(value):
    value = value.strip()
    if value != 'auto':
        return str(IPv4Address(value)) if value else ''

    try:
        rows = Path('/proc/net/route').read_text(encoding='ascii').splitlines()
        header, *routes = (line.split() for line in rows if line.strip())
        if header[:8] != 'Iface Destination Gateway Flags RefCnt Use Metric Mask'.split():
            raise ValueError
        defaults = []
        for fields in routes:
            if len(fields) < 8 or not all(re.fullmatch('[0-9a-fA-F]{8}', fields[i]) for i in (1, 2, 7)):
                raise ValueError
            if fields[7] == '00000000':
                defaults.append(fields)

        # Never choose between competing gateways or allow a whole subnet.
        route, = defaults
        # 0003 = RTF_UP | RTF_GATEWAY.
        if not re.fullmatch(r'eth[0-9]+', route[0]) or route[1] != '00000000' or route[3] != '0003':
            raise ValueError
        # Linux prints the network-order bytes as a native-endian integer.
        ip = IPv4Address(int(route[2], 16).to_bytes(4, sys.byteorder))
        if not any(ip in IPv4Network(net) for net in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')):
            raise ValueError
        return str(ip)
    except (OSError, ValueError):
        raise ValueError('Cannot identify a unique Docker gateway. Set NAS_GATEWAY manually to a trusted IPv4 address.') from None

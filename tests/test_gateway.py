"""Use synthetic Linux route tables without consulting the test host."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

if Path(__file__).parent.name == 'tests':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'container'))

from gateway import gateway_address


HEADER = 'Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT\n'
DEFAULT = 'eth1 00000000 01001EAC 0003 0 0 0 00000000 0 0 0\n'
DIRECT = 'eth1 00001EAC 00000000 0001 0 0 0 00FFFFFF 0 0 0\n'


class GatewayTest(unittest.TestCase):
    def test_auto_is_opt_in(self):
        with patch.object(Path, 'read_text', side_effect=AssertionError):
            self.assertEqual(gateway_address(' '), '')
            self.assertEqual(gateway_address(' 172.30.0.1 '), '172.30.0.1')
            for value in ('eth0', '::1', '172.30.0.0/16', '172.30.0.1; allow all'):
                with self.assertRaises(ValueError):
                    gateway_address(value)

    def test_docker_default_route_among_multiple_interfaces(self):
        table = HEADER + DIRECT + DEFAULT + DIRECT.replace('eth1', 'eth0').replace('1EAC', '1FAC')
        with patch.object(Path, 'read_text', return_value=table):
            self.assertEqual(gateway_address('auto'), '172.30.0.1')

    def test_missing_ambiguous_or_malformed_routes_fail_closed(self):
        for table in ('', HEADER + DIRECT, HEADER + DEFAULT + DEFAULT.replace('1EAC', '1FAC'),
                      HEADER + DEFAULT + 'eth0 00000000', 'bad header\n' + DEFAULT,
                      HEADER + DEFAULT.replace('0003', '0001'), HEADER + DEFAULT.replace('eth1', 'lo'),
                      HEADER + DEFAULT + DEFAULT.replace('00000000 0 0 0', 'bogus 0 0 0'),
                      HEADER + DEFAULT.replace('01001EAC', 'not-an-ip')):
            with self.subTest(table=table), patch.object(Path, 'read_text', return_value=table):
                with self.assertRaisesRegex(ValueError, 'NAS_GATEWAY manually'):
                    gateway_address('auto')
        with patch.object(Path, 'read_text', side_effect=PermissionError):
            with self.assertRaisesRegex(ValueError, 'NAS_GATEWAY manually'):
                gateway_address('auto')

    def test_only_private_gateways(self):
        for value in ('00000000', '0100007F', '0100FEA9', '08080808', 'FFFFFFFF', '010200C0'):
            with self.subTest(value=value), patch.object(Path, 'read_text',
                                                       return_value=HEADER + DEFAULT.replace('01001EAC', value)):
                with self.assertRaisesRegex(ValueError, 'NAS_GATEWAY manually'):
                    gateway_address('auto')


if __name__ == '__main__':
    unittest.main()

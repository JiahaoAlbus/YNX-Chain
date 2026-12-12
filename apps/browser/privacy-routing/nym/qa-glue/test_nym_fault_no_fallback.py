"""Exercise the actual fixed HEAD client against owned SOCKS faults, without public traffic."""
import socket
import threading
import time
import unittest
from unittest.mock import patch

import nym_https_head_probe as probe


class NoDirectFallback(unittest.TestCase):
    def exercise(self, refused):
        with socket.socket() as direct, socket.socket() as proxy:
            direct.bind(('127.0.0.1', 0))
            direct.listen()
            direct.settimeout(.1)
            # Demonstrate that this sink can actually observe a direct dial.
            with socket.socket() as calibration:
                calibration.connect(direct.getsockname())
                accepted, _ = direct.accept()
                accepted.close()
            proxy.bind(('127.0.0.1', 0))
            proxy.listen()
            proxy.settimeout(2)
            observed = []
            errors = []

            def exact(sock, size):
                result = bytearray()
                while len(result) < size:
                    chunk = sock.recv(size - len(result))
                    if not chunk:
                        raise RuntimeError('fixture-client-closed')
                    result.extend(chunk)
                return bytes(result)

            def serve():
                try:
                    connection, _ = proxy.accept()
                    with connection:
                        connection.settimeout(2)
                        self.assertEqual(exact(connection, 3), b'\x05\x01\x00')
                        connection.sendall(b'\x05\x00')
                        header = exact(connection, 5)
                        self.assertEqual(header[:4], b'\x05\x01\x00\x03')
                        self.assertEqual(exact(connection, header[4]), probe.HOST.encode('ascii'))
                        self.assertEqual(exact(connection, 2), b'\x01\xbb')
                        observed.append('SOCKS_DOMAIN_CONNECT')
                        if refused:
                            connection.sendall(b'\x05\x05\x00\x01' + bytes(6))
                        # Closing this owned accepted connection models backend loss.
                except BaseException as error:
                    errors.append(error)

            server = threading.Thread(target=serve)
            server.start()
            events = []
            lookups = []

            def trap(host, port, *args, **kwargs):
                lookups.append(host)
                if host != probe.HOST:
                    raise OSError('fixture-unapproved-lookup')
                return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', direct.getsockname())]

            with socket.socket() as client:
                client.connect(proxy.getsockname())
                with patch.object(socket, 'getaddrinfo', trap):
                    with self.assertRaisesRegex(probe.PhaseFailure, 'SOCKS_CONNECT_REJECTED' if refused else 'SOCKS_EOF'):
                        probe.over_connected_proxy(client, lambda event, **data: events.append((event, data)),
                                                   time.monotonic() + 3)
            server.join(timeout=2)
            self.assertFalse(server.is_alive())
            self.assertEqual(errors, [])
            self.assertEqual(observed, ['SOCKS_DOMAIN_CONNECT'])
            self.assertEqual(lookups, [], 'the fixed client must not resolve its target locally')
            with self.assertRaises(socket.timeout):
                direct.accept()
            self.assertFalse(any(name == 'tls_verified' for name, _ in events))
            self.assertEqual(events[-1][0], 'first_failure')

    def test_backend_socket_eof_never_dials_target(self):
        self.exercise(refused=False)

    def test_socks_refusal_never_dials_target(self):
        self.exercise(refused=True)


if __name__ == '__main__':
    unittest.main()

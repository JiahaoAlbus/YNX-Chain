#!/usr/bin/env python3
"""Verify the pinned Lyrebird PT's upstream SOCKS refusal using only loopback listeners."""
import argparse
import base64
import hashlib
import json
import os
import select
import socket
import struct
import subprocess
import tempfile
import time
from pathlib import Path


LYREBIRD_SHA256 = '7c0ac55caec0d0977477cbe3fcba4ea35867d84876af7d61c7f7373b1f2f3e1d'
LOOPBACK = '127.0.0.1'


def require(value, message):
    if not value:
        raise RuntimeError(message)


def listener():
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind((LOOPBACK, 0))
    sock.listen(2)
    sock.settimeout(5)
    return sock


def exact(sock, count):
    data = bytearray()
    while len(data) < count:
        part = sock.recv(count - len(data))
        require(part, 'peer closed before sending a complete record')
        data.extend(part)
    return bytes(data)


def method_port(output):
    data = bytearray()
    deadline = time.monotonic() + 6
    while b'CMETHODS DONE\n' not in data:
        remaining = deadline - time.monotonic()
        require(remaining > 0 and select.select([output], [], [], remaining)[0], 'PT handshake timed out')
        part = os.read(output.fileno(), 4096)
        require(part and len(data) + len(part) <= 65536, 'PT handshake closed or exceeded bound')
        data.extend(part.replace(b'\r', b''))
    lines = [line for line in data.splitlines() if not line.startswith((b'LOG ', b'STATUS '))]
    require(len(lines) == 4 and lines[:2] == [b'VERSION 1', b'PROXY DONE']
            and lines[3] == b'CMETHODS DONE', 'PT did not acknowledge the upstream before its method')
    prefix = b'CMETHOD obfs4 socks5 127.0.0.1:'
    require(lines[2].startswith(prefix), 'PT advertised an unexpected method or nonlocal endpoint')
    port = int(lines[2][len(prefix):])
    require(1024 <= port <= 65535, 'PT advertised an invalid port')
    return port


def refuse_at_proxy(upstream, bridge_port):
    with upstream.accept()[0] as connection:
        connection.settimeout(5)
        require(exact(connection, 1) == b'\x05', 'upstream did not receive a SOCKS5 greeting')
        methods = exact(connection, exact(connection, 1)[0])
        require(0 in methods, 'upstream did not offer unauthenticated local SOCKS')
        connection.sendall(b'\x05\x00')
        require(exact(connection, 4) == b'\x05\x01\x00\x01', 'unexpected upstream CONNECT')
        require(exact(connection, 4) == socket.inet_aton(LOOPBACK)
                and exact(connection, 2) == struct.pack('!H', bridge_port),
                'upstream request did not identify the fixture listener')
        connection.sendall(b'\x05\x05\x00\x01' + b'\x00' * 6)


def exercise(binary):
    with listener() as upstream, listener() as bridge, tempfile.TemporaryDirectory() as state:
        bridge_port = bridge.getsockname()[1]
        env = {'PATH': '/usr/bin:/bin', 'HOME': state, 'TOR_PT_STATE_LOCATION': state,
               'TOR_PT_MANAGED_TRANSPORT_VER': '1', 'TOR_PT_EXIT_ON_STDIN_CLOSE': '1',
               'TOR_PT_CLIENT_TRANSPORTS': 'obfs4',
               'TOR_PT_PROXY': f'socks5://{LOOPBACK}:{upstream.getsockname()[1]}'}
        with subprocess.Popen([str(binary)], env=env, cwd=state, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
            try:
                port = method_port(child.stdout)
                with socket.create_connection((LOOPBACK, port), timeout=5) as client:
                    client.sendall(b'\x05\x01\x02')
                    require(exact(client, 2) == b'\x05\x02', 'PT did not accept bridge parameters')
                    # Synthetic obfs4 node/public bytes; no real bridge or target is contacted.
                    cert = base64.b64encode(bytes(range(52))).rstrip(b'=')
                    user = b'cert=' + cert + b';iat-mode=0'
                    client.sendall(b'\x01' + bytes([len(user)]) + user + b'\x01\x00')
                    require(exact(client, 2) == b'\x01\x00', 'PT rejected synthetic SOCKS arguments')
                    client.sendall(b'\x05\x01\x00\x01' + socket.inet_aton(LOOPBACK) + struct.pack('!H', bridge_port))
                    refuse_at_proxy(upstream, bridge_port)
                    reply = exact(client, 4)
                    require(reply[0] == 5 and reply[1] != 0, 'upstream refusal was presented as success')
                require(not select.select([bridge], [], [], 0)[0], 'PT attempted a direct connection')
            finally:
                child.stdin.close()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.terminate()
                    try:
                        child.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(timeout=2)
            require(child.returncode == 0, 'PT did not exit cleanly after closing its control input')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('lyrebird', type=Path)
    binary = parser.parse_args().lyrebird.resolve(strict=True)
    require(hashlib.sha256(binary.read_bytes()).hexdigest() == LYREBIRD_SHA256,
            'Lyrebird does not match the selected publisher input')
    exercise(binary)
    print(json.dumps(dict(sha256=LYREBIRD_SHA256, proxyAcknowledged=True,
                          receivedLoopbackBridgeConnect=True, refusalReachedClient=True,
                          directBridgeConnection=False, cleanExit=True,
                          networkScope='loopback only', nymNetwork='not run')))


if __name__ == '__main__':
    main()

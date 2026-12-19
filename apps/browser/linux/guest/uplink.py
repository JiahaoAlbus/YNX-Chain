"""Single-use, socket-activated Nym worker for the Tor bridge only."""
import asyncio
import os
from pathlib import Path
import pwd
import signal
import socket
import sys

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
from guest.broker import Broker, receive_listener, log
from guest.chain import CHANNEL, ENTRY
from guest.route import activated_socket, peer
from tor_session import chain_target


async def main():
    if (os.getuid() == 0 or os.getppid() != 1 or len(sys.argv) != 1
            or pwd.getpwuid(os.geteuid()).pw_name != "ynx-net-uplink"):
        raise SystemExit("expected supervised link")
    target = chain_target()
    with activated_socket(socket.SOCK_SEQPACKET, CHANNEL) as server:
        server.settimeout(4)
        channel, _ = server.accept()
    with channel:
        if peer(channel)[1] != pwd.getpwnam("ynx-net-chain").pw_uid:
            raise PermissionError("expected chain broker")
        channel.settimeout(4)
        listener = receive_listener(channel, "uplink", ENTRY)
        channel.setblocking(False)
        worker = Broker("uplink", channel, target)
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, worker.closing.set)
        log("nym-bridge-boundary", mode="uplink")
        await worker.serve(listener)


if __name__ == "__main__":
    asyncio.run(main())

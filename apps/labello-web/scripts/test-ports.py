"""Run a test command with distinct loopback ports inherited by its workers."""

import os
import socket
import sys
from contextlib import ExitStack

separator = sys.argv.index("--")
names = sys.argv[1:separator]
command = sys.argv[separator + 1 :]

# Reserve explicit ports first so automatic choices cannot take an override.
# Hold all reservations until the runner takes over. Python sockets close on exec.
with ExitStack() as reservations:
    for name in sorted(names, key=lambda key: key not in os.environ):
        listener = reservations.enter_context(socket.socket())
        listener.bind(("127.0.0.1", int(os.environ.get(name, "0"))))
        os.environ[name] = str(listener.getsockname()[1])

    os.execvp(command[0], command)

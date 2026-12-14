"""The same provider with no SDK: a socket and one JSON object per line.

This is everything a provider in any language has to do:

  1. connect to the address in VEYR_COLLECTOR and say hello with its token
  2. when asked to mark, send what happened since the last mark
  3. answer the mark

    python3 outbox_watcher.py <folder>
"""
import json
import os
import socket
import sys
import time
from urllib.parse import parse_qs, urlparse

address = urlparse(os.environ["VEYR_COLLECTOR"])  # tcp://127.0.0.1:PORT?token=…
token = parse_qs(address.query)["token"][0]
folder = sys.argv[1] if len(sys.argv) > 1 else "outbox"
os.makedirs(folder, exist_ok=True)
seen = set(os.listdir(folder))

connection = socket.create_connection((address.hostname, address.port))


def send(event):
    connection.sendall((json.dumps(event) + "\n").encode("utf-8"))


send({"type": "hello", "v": 0, "provider": "outbox-py", "process": "outbox", "kind": "other", "token": token})

for line in connection.makefile("r", encoding="utf-8"):
    message = json.loads(line)
    if message["type"] != "mark":
        continue  # "welcome" and "done" need no answer from this provider
    for name in sorted(os.listdir(folder)):
        if name in seen:
            continue
        seen.add(name)
        with open(os.path.join(folder, name), encoding="utf-8") as handle:
            text = handle.read()
        send({
            "type": "effect",
            "kind": "email",
            "title": name,
            "show": {"as": "text", "value": text},
            "t": time.time() * 1000,
        })
    send({"type": "marked", "step": message["step"]})

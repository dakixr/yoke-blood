"""Unix proxy that cuts the first event stream just before settlement."""

import contextlib
import select
import socket
import socketserver
import threading


@contextlib.contextmanager
def drop_once(f):
    cut = threading.Event()

    class Relay(socketserver.BaseRequestHandler):
        def handle(self):
            with (
                contextlib.suppress(ConnectionError),
                socket.socket(socket.AF_UNIX) as upstream,
            ):
                upstream.connect(f.info["socket"])
                data = self.request.recv(65536)
                event_stream = data.startswith(b"GET /api/v1/event?")
                upstream.sendall(data)
                tail = b""
                while True:
                    ready, _, _ = select.select([self.request, upstream], [], [], 10)
                    if not ready:
                        return
                    for src in ready:
                        data = src.recv(65536)
                        if not data:
                            return
                        if event_stream and src is upstream and not cut.is_set():
                            if b"settled" in tail + data:
                                cut.set()
                                return
                            tail = data[-16:]
                        (upstream if src is self.request else self.request).sendall(
                            data
                        )

    path = str(f.home / "relay.sock")
    with socketserver.ThreadingUnixStreamServer(path, Relay) as server:
        server.daemon_threads = True
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        f.env["ATTACH_SOCKET"] = path
        try:
            yield cut
        finally:
            server.shutdown()
            thread.join()

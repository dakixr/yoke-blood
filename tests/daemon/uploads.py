"""Image projection, pinning and traversal defenses."""

import base64
import hashlib
import hmac
import http.client
import json
from pathlib import Path
import tempfile
import sys
from parity import call, start

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def upload(rec, name, data):
    head = f'--test\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\nContent-Type: image/png\r\n\r\n'
    c = http.client.HTTPConnection("127.0.0.1", rec["port"], timeout=5)
    try:
        c.request(
            "POST",
            "/api/v1/upload",
            head.encode() + data + b"\r\n--test--\r\n",
            {
                "Content-Type": "multipart/form-data; boundary=test",
                "Authorization": "Bearer " + rec["token"],
            },
        )
        r = c.getresponse()
        return r.status, json.loads(r.read())
    finally:
        c.close()


def run(binary):
    with (
        tempfile.TemporaryDirectory() as tmp,
        start(binary, Path(tmp) / "home") as (_, r),
    ):
        nonce = "ab" * 32
        proof = hmac.new(
            r["token"].encode(),
            f"yoke-daemon-identity-v1\0{nonce}:{r['port']}".encode(),
            hashlib.sha256,
        ).hexdigest()
        assert call(r, "daemon/identity?nonce=" + nonce, headers={}) == (
            200,
            dict(data=dict(proof=proof)),
        )
        assert call(r, "openapi.json", headers={})[1]["paths"]["/api/v1/session"]
        assert call(r, "fs/read?directory=" + tmp + "&path=..%2fother")[0] == 403
        (Path(tmp) / "link").symlink_to("home/scenario")
        assert call(r, "fs/read?directory=" + tmp + "&path=link")[0] == 404
        assert upload(r, "../escape.png", PNG)[0] >= 400
        assert upload(r, "bad.png", b"bad")[0] >= 400
        code, result = upload(r, "image.png", PNG)
        assert code == 200, result
        image = {k: result["data"][k] for k in ("uri", "name", "mime")}
        image["type"] = "file"
        for name in ("test", "other"):
            assert (
                call(r, "session", dict(id=name, location=dict(directory=tmp)))[0]
                == 200
            )
        body = dict(prompt=dict(text="See", attachments=[image]))
        assert call(r, "session/test/prompt", body)[0] == 200
        assert call(r, "session/other/prompt", body)[0] == 403
        assert (
            call(r, "session/test/wait?timeoutMs=5000", {})[1]["data"]["state"]
            == "idle"
        )
        assert call(r, "session/test/prompt", dict(prompt=dict(text="Again")))[0] == 200
        assert (
            call(r, "session/test/wait?timeoutMs=5000", {})[1]["data"]["state"]
            == "idle"
        )
        rows = [
            json.loads(line)
            for line in (Path(tmp) / "home/requests").read_text().splitlines()
        ]
        turns = [x for x in rows if not x["title"]]
        assert len(turns) == 2 and all(
            "image_url" in json.dumps(x["body"]["messages"]) for x in turns
        )
        print("identity proof, OpenAPI, paths, image validation and replay passed")


if __name__ == "__main__":
    run(sys.argv[1])

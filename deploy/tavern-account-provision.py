#!/usr/bin/env python3
"""Project one verified Main subject through the private loopback Synapse endpoint."""

import argparse
import json
import os
from pathlib import Path
import re
import stat
import sys
import urllib.error
import urllib.request

URL = "http://127.0.0.1:13102/_parallellines/tavern-account-provision/v1"
TOKEN = Path("/data/services/parallellines-entertainment/data/synapse/tavern-account-provision-token")
MAX_INPUT = 128


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _unique_pairs(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate key")
    return result


def parse_input(raw):
    if not raw or len(raw) > MAX_INPUT:
        raise ValueError("invalid client input")
    value = json.loads(raw, object_pairs_hook=_unique_pairs)
    if (type(value) is not dict or set(value) != {"subject"} or type(value["subject"]) is not str
            or not re.fullmatch(r"[1-9][0-9]{0,18}", value["subject"])):
        raise ValueError("invalid projection subject")
    return value["subject"]


def service_token():
    fd = os.open(TOKEN, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(stream.fileno())
        if (os.geteuid() != 0 or not stat.S_ISREG(st.st_mode)
                or stat.S_IMODE(st.st_mode) != 0o600 or st.st_nlink != 1):
            raise ValueError("invalid token permissions")
        token = stream.read(48)
    if not re.fullmatch(rb"[A-Za-z0-9_-]{43}\n?", token):
        raise ValueError("invalid token file")
    return token.rstrip(b"\n").decode("ascii")


def project(subject, apply, token, opener=None):
    opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    request = urllib.request.Request(
        URL, data=json.dumps({"subject": subject, "apply": apply}).encode("ascii"),
        method="POST",
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
    )
    with opener.open(request, timeout=8) as response:
        payload = response.read(MAX_INPUT + 1)
    if len(payload) > MAX_INPUT:
        raise ValueError("invalid projection response")
    value = json.loads(payload, object_pairs_hook=_unique_pairs)
    allowed = {"present", "conflict"} | ({"created"} if apply else {"missing"})
    if type(value) is not dict or set(value) != {"status"} or value["status"] not in allowed:
        raise ValueError("invalid projection response")
    return value["status"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        subject = parse_input(sys.stdin.buffer.read(MAX_INPUT + 1))
        status = project(subject, args.apply, service_token())
    except (OSError, ValueError, TypeError):
        print("projection_unavailable", file=sys.stderr)
        return 1
    print(json.dumps({"status": status}, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main())

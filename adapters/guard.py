"""Fail-closed, server-side Websites Command Center runner. Python 3.10+ stdlib."""
import json
import re
import time
import uuid
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Guard:
    def __init__(self, origin: str, engine: str, token: str):
        u = urlsplit(origin)
        if (u.scheme != "https" or not u.hostname or u.username or u.password
                or origin != "https://" + u.netloc or not engine or len(token) < 32):
            raise ValueError("Use the HTTPS origin and a distinct runner key.")
        self.endpoint = origin + "/api/coordinate"
        self.engine, self._key = engine, token
        self._opener = build_opener(_NoRedirect)

    def call(self, **payload):
        req = Request(self.endpoint, method="POST",
                      headers={"Content-Type": "application/json",
                               "X-WCC-Engine": self.engine,
                               "Authorization": "Bearer " + self._key},
                      data=json.dumps(payload).encode())
        with self._opener.open(req, timeout=10) as response:
            result = json.load(response)
            if result.get("error"):
                raise RuntimeError(result["error"])
            return result

    def heartbeat(self, version, mode="observe"):
        return self.call(action="heartbeat", version=version, mode=mode)

    def status(self, request_id, fence):
        return self.call(action="status", requestId=request_id, fence=fence)

    def conditional(self, *, site, scope, read, compare_and_set, verify, record, request_id=None):
        """compare_and_set MUST check the destination fence and revision atomically."""
        if not all(map(callable, (read, compare_and_set, verify, record))):
            raise TypeError("All callbacks are required.")
        request_id = request_id or str(uuid.uuid4())
        before = read()
        identity = {k: before[k] for k in ("url", "postId", "revision")}
        claim = self.call(action="reserve", requestId=request_id, site=site, scope=scope, **identity)
        if not claim.get("ok") or claim.get("phase") != "reserved" or type(claim.get("fence")) is not int:
            raise RuntimeError("Missing reservation.")
        operation = {"requestId": request_id, "fence": claim["fence"]}

        def best_effort(outcome):
            try:
                self.call(action="finish", outcome=outcome, **operation)
            except Exception:
                pass  # The original failure stands; never infer permission from it.

        try:
            record({**operation, **identity, "site": site, "scope": scope})
            current = read()
            if any(current[k] != v for k, v in identity.items()):
                raise RuntimeError("Identity or revision changed. Re-plan.")
        except Exception:
            best_effort("aborted")
            raise
        permit = self.call(action="begin", currentRevision=current["revision"], **operation)
        if (permit.get("permission") != "one-conditional-attempt" or not permit.get("ok")
                or permit.get("fence") != claim["fence"] or permit.get("leaseUntil", 0) <= time.time()):
            raise RuntimeError("No current authorization.")
        try:
            result = compare_and_set({**operation, "expected": current, "leaseUntil": permit["leaseUntil"]})
            proof = verify(result, read())
            if not isinstance(proof, str) or not re.fullmatch(r"[a-f0-9]{64}", proof):
                raise RuntimeError("Read-back did not prove the result.")
        except Exception:
            best_effort("uncertain")
            raise
        self.call(action="finish", outcome="verified", proof=proof, **operation)
        return {**operation, "proof": proof}

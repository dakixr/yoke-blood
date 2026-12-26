"""Account for every completed model request, including internal and delegated work."""

import json
import math
import sys

from cooperation import base, fixture, turn


def run(binary):
    replies = [{"text": x} for x in ["first reply", "checkpoint", "child reply"]]
    with fixture(binary, replies) as (api, db, requests):
        assert api(base + "usage")["subtree"]["requests"] == 0
        turn(api, "hello")
        api(base + "title/regenerate", {})
        api(base + "compact", {"reason": "manual"}, status=202)
        assert api(base + "wait?timeoutMs=5000", {})["state"] == "idle"
        task = api(base + "task", {"task": "Review", "title": "Review"})
        child = "session/" + task["childSessionID"] + "/"
        assert api(child + "wait?timeoutMs=5000", {})["state"] == "idle"
        kinds = [
            json.loads(data)["call_kind"]
            for (data,) in db.execute(
                "SELECT data FROM usage_events WHERE session_id='root' ORDER BY completed_at"
            )
        ]
        assert kinds == ["model_iteration", "title", "compaction"], kinds
        assert len(requests()) == 3  # requests() filters title generation.
        report = api(base + "usage")
        assert report["session"]["requests"] == 3
        assert api(child + "usage")["subtree"]["requests"] == 1
        assert len(report["sessions"]) == 2
        total = report["subtree"]
        assert total["requests"] == 4 and total["totalTokens"] == 4080, report
        assert total["inputTokens"] == 4000 and total["outputTokens"] == 80
        assert total["unknownCostRequests"] == 0
        assert math.isclose(total["estimatedCostUSD"], 4 * 0.000162)
        assert len(report["models"]) == 1 and report["models"][0]["requests"] == 4
        assert api(base + "usage") == report
        print("Usage includes titles, compaction, and delegate costs exactly once.")


if __name__ == "__main__":
    run(sys.argv[1])

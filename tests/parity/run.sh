#!/usr/bin/env bash
# Records both implementations on every scenario and compares them: run.sh YOKE YOKE_BLOOD
set -uo pipefail
cd "$(dirname "$0")"; mkdir -p ../../build; failed=0
for s in scenarios/*.json; do
    n=$(basename "$s" .json)
    ./record.sh "$s" "../../build/py-$n" "$1" --model opencode-go:deepseek-v4.1-flash --headless "Fix the notes" &
    ./record.sh "$s" "../../build/blood-$n" "$2" --model opencode-go:deepseek-v4.1-flash --headless "Fix the notes" &
done
wait
for s in scenarios/*.json; do
    n=$(basename "$s" .json); echo "== $n"
    python3 compare.py "../../build/py-$n/requests.jsonl" "../../build/blood-$n/requests.jsonl" ${3-} || failed=1
done
exit $failed

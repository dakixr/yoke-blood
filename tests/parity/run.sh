#!/usr/bin/env bash
# Records both implementations on every scenario and compares them: run.sh YOKE YOKE_BLOOD
set -uo pipefail
cd "$(dirname "$0")"; mkdir -p ../../build; failed=0
# More at once can push Python Yoke's daemon past its 5-second startup limit.
slot() { while [ "$(jobs -rp | wc -l)" -ge "${JOBS:-4}" ]; do wait -n; done; }
# On a busy machine the daemon can still miss that limit. Retry only then.
reference() {
    for _ in 1 2 3; do
        ./record.sh "$@"
        grep -q 'daemon did not start within' "$2/stderr" || return 0
    done
}
for s in scenarios/*.json; do
    n=$(basename "$s" .json) py=opencode-go:deepseek-v4.1-flash blood=opencode-go:deepseek-v4.1-flash
    model=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d.get("model", "") if isinstance(d, dict) else "")' "$s")
    # Python Yoke refuses models it does not know, so both catalogs define the same gateway.
    [ -n "$model" ] && py=gateway:$model blood=gateway:$model
    ref="$s"
    if [ "$n" = media ]; then
        ref=../../build/python-media.json
        sed 's/"view_img"/"attach_image"/g' "$s" >"$ref"
    fi
    slot; reference "$ref" "../../build/py-$n" "$1" --model "$py" --headless "Fix the notes" &
    slot; ./record.sh "$s" "../../build/blood-$n" "$2" --model "$blood" --headless "Fix the notes" &
done
wait
for s in scenarios/*.json; do
    n=$(basename "$s" .json); echo "== $n"
    python3 compare.py "../../build/py-$n/requests.jsonl" "../../build/blood-$n/requests.jsonl" ${3-} || failed=1
done
exit $failed

#!/usr/bin/env bash
# Checks certificate handling against local OpenSSL servers: scripts/test_tls.sh path/to/fetch
set -uo pipefail
fetch=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
tmp=$(mktemp -d); pids=()
trap 'kill "${pids[@]}" 2>/dev/null; rm -rf "$tmp"' EXIT
cd "$tmp"
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -subj /CN=test-ca -days 30 2>/dev/null
port=$((20000 + RANDOM % 20000))
serve() { # name san notbefore notafter [s_server flags]
    local name=$1 san=$2 from=$3 to=$4; shift 4
    openssl req -newkey rsa:2048 -nodes -keyout "$name.key" -out "$name.csr" -subj "/CN=$name" 2>/dev/null
    openssl x509 -req -in "$name.csr" -CA ca.pem -CAkey ca.key -not_before "$from" -not_after "$to" \
        -extfile <(echo "subjectAltName=$san") -out "$name.pem" 2>/dev/null
    openssl s_server -accept "127.0.0.1:$port" -cert "$name.pem" -key "$name.key" -www "$@" >/dev/null 2>&1 &
    pids+=($!)
    eval "$name=$port"; port=$((port + 1))
}
old=20200101000000Z now=20250101000000Z later=20400101000000Z
serve good DNS:localhost $now $later
serve expired DNS:localhost $old $now
serve wrong DNS:other.test $now $later
serve ip IP:127.0.0.1 $now $later
serve tls12 DNS:localhost $now $later -tls1_2
sleep 0.5
failed=0
check() { # label expected url [ca file]
    local out; out=$(SSL_CERT_FILE=${4-$tmp/ca.pem} "$fetch" "$3" 2>&1)
    if grep -q "$2" <<<"$out"; then echo "ok   $1"; else echo "FAIL $1: $out"; failed=1; fi
}
check "trusted certificate" " 200 " "https://localhost:$good/"
check "TLS 1.2" " 200 " "https://localhost:$tls12/"
check "IP address in certificate" " 200 " "https://127.0.0.1:$ip/"
check "expired" "certificate has expired" "https://localhost:$expired/"
check "wrong host" "hostname mismatch" "https://localhost:$wrong/"
check "unknown CA" "certificate rejected" "https://localhost:$good/" /dev/null
exit $failed

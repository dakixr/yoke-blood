# Source before `blood` on macOS so headers and libraries both come from Homebrew's OpenSSL 3.
if [ -d /opt/homebrew/opt/openssl@3 ]; then
    export CPATH=/opt/homebrew/opt/openssl@3/include
    export LIBRARY_PATH=/opt/homebrew/opt/openssl@3/lib
    export PATH=/opt/homebrew/opt/openssl@3/bin:$PATH
fi

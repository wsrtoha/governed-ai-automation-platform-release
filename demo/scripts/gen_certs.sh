#!/usr/bin/env bash
# Generate a throwaway local CA and a server certificate for the mocked API hosts.
# Test-only material: never reuse it anywhere else.
set -euo pipefail
OUT="${1:-$(dirname "$0")/../mock/certs}"
mkdir -p "$OUT"; cd "$OUT"
HOSTS="sheets.googleapis.com oauth2.googleapis.com www.googleapis.com api.telegram.org api.openai.com api.anthropic.com mock-apis localhost"
SAN=$(for h in $HOSTS; do printf 'DNS:%s,' "$h"; done)IP:127.0.0.1
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=P12 demo test CA" -keyout ca.key -out ca.crt >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -subj "/CN=mock-apis" -keyout server.key -out server.csr >/dev/null 2>&1
printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n' "$SAN" > ext.cnf
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 30 -extfile ext.cnf -out server.crt >/dev/null 2>&1
rm -f server.csr ext.cnf ca.srl
echo "certs in $OUT (CA: ca.crt)"

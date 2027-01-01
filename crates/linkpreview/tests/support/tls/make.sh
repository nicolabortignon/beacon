#!/bin/sh
# Makes the test certificates in this folder: a made-up CA, and a server certificate it signs for
# site.test and 127.0.0.1, both valid from 2000 to 2126. The key is a test fixture, not a secret: it
# only ever serves the fetcher tests' local server. Run it from this folder, with OpenSSL.
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

openssl ecparam -name prime256v1 -genkey -noout -out "$tmp/ca.key"
openssl req -x509 -new -key "$tmp/ca.key" -sha256 -not_before 20000101000000Z -not_after 21261231000000Z -subj "/CN=Beacon test CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -outform DER -out ca.der

openssl ecparam -name prime256v1 -genkey -noout -out "$tmp/server.key"
openssl pkcs8 -topk8 -nocrypt -in "$tmp/server.key" -outform DER -out server.key.der
openssl req -new -key "$tmp/server.key" -subj "/CN=site.test" -out "$tmp/server.csr"
cat > "$tmp/server.ext" <<'EXT'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=DNS:site.test,IP:127.0.0.1
EXT
openssl x509 -req -in "$tmp/server.csr" -CA ca.der -CAform DER -CAkey "$tmp/ca.key" \
  -CAcreateserial -CAserial "$tmp/ca.srl" -not_before 20000101000000Z -not_after 21261231000000Z -sha256 -extfile "$tmp/server.ext" \
  -outform DER -out server.der

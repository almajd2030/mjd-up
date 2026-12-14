#!/bin/bash
# Local TLS for the private prototype: a CA plus a server certificate for this computer's LAN address.
# Works on Linux and macOS. On Windows run it inside WSL.
# The CA private key never leaves this computer. Only ca.pem (public) is ever shared.
set -e
DIR="${1:-$(cd "$(dirname "$0")/.." && pwd)/data/tls}"
mkdir -p "$DIR"

lan_ips() {
  case "$(uname -s)" in
    Darwin)
      for i in en0 en1 en2; do ip=$(ipconfig getifaddr "$i" 2>/dev/null || true); [ -n "$ip" ] && echo "$ip"; done
      ;;
    Linux)
      hostname -I 2>/dev/null | tr ' ' '\n' | grep -v '^$' || true
      ;;
    *)
      echo "unsupported OS: $(uname -s)" >&2; exit 1
      ;;
  esac
}

SAN="DNS:localhost,IP:127.0.0.1"
for ip in $(lan_ips); do
  case "$ip" in 127.*|::*) continue;; esac
  SAN="$SAN,IP:$ip"
done

if [ ! -f "$DIR/ca.key" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$DIR/ca.key" -out "$DIR/ca.pem" -days 3650 \
    -subj "/CN=Wisaal Local CA" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
  echo "new CA created: $DIR/ca.pem"
else
  echo "reusing existing CA: $DIR/ca.pem"
fi

openssl req -newkey rsa:2048 -nodes -keyout "$DIR/server.key" -out "$DIR/server.csr" \
  -subj "/CN=wisaal-local" 2>/dev/null
printf "subjectAltName=%s\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n" "$SAN" > "$DIR/ext.cnf"
openssl x509 -req -in "$DIR/server.csr" -CA "$DIR/ca.pem" -CAkey "$DIR/ca.key" -CAcreateserial \
  -out "$DIR/server.pem" -days 825 -extfile "$DIR/ext.cnf" 2>/dev/null

echo "server certificate covers: $SAN"
openssl x509 -in "$DIR/server.pem" -noout -ext subjectAltName | tail -1 | sed 's/^/  /'
echo "CA SHA-256 fingerprint (share this line, never the .key file):"
openssl x509 -in "$DIR/ca.pem" -noout -fingerprint -sha256 | sed 's/^/  /'

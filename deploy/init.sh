#!/usr/bin/env sh
# One-time setup on the host: creates deploy/.env with random secrets and the simulator password.
# Usage: sh init.sh [domain]      e.g. sh init.sh 20.10.30.40.sslip.io   (default: <public-ip>.sslip.io)
set -eu
cd "$(dirname "$0")"

DOMAIN="${1:-}"
if [ -z "$DOMAIN" ]; then
  IP="$(curl -fsS https://api.ipify.org 2>/dev/null || true)"
  [ -n "$IP" ] && DOMAIN="$IP.sslip.io"
fi
[ -n "$DOMAIN" ] || { echo "Cần truyền domain: sh init.sh <domain>"; exit 1; }

secret() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

if [ -f .env ]; then
  echo ".env đã tồn tại, giữ nguyên (xóa file nếu muốn tạo lại)."
else
  sed -e "s|^DOMAIN=.*|DOMAIN=$DOMAIN|" \
      -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(secret)|" \
      -e "s|^API_TOKEN=.*|API_TOKEN=$(secret)|" \
      -e "s|^INTERNAL_WEBHOOK_TOKEN=.*|INTERNAL_WEBHOOK_TOKEN=$(secret)|" \
      -e "s|^N8N_MANUAL_TOKEN=.*|N8N_MANUAL_TOKEN=$(secret)|" \
      -e "s|^N8N_ENCRYPTION_KEY=.*|N8N_ENCRYPTION_KEY=$(secret)|" \
      .env.example > .env
  chmod 600 .env
  echo "Đã tạo deploy/.env cho DOMAIN=$DOMAIN"
fi

if [ ! -f sim_auth.caddy ]; then
  SIM_PASSWORD="$(secret | cut -c1-12)"
  HASH="$(docker run --rm caddy:2-alpine caddy hash-password --plaintext "$SIM_PASSWORD")"
  printf 'basic_auth {\n\tadmin %s\n}\n' "$HASH" > sim_auth.caddy
  echo "Simulator: https://sim.$DOMAIN  tài khoản: admin  mật khẩu: $SIM_PASSWORD  (hãy lưu lại)"
fi

echo
echo "Tiếp theo: nhập GROQ_API_KEY vào deploy/.env, rồi chạy: docker compose up -d --build"

#!/bin/sh
# Converte a escolha simples do .env na diretiva que o Caddyfile aceita.
set -eu

: "${DECUPA_DOMAIN:?DECUPA_DOMAIN precisa ser definida}"
DECUPA_CADDY_SITE="$DECUPA_DOMAIN"
DECUPA_CADDY_PROXY_SCHEME=""

case "${DECUPA_TLS_MODE:-auto}" in
  auto)
    DECUPA_CADDY_GLOBAL=""
    DECUPA_CADDY_TLS=""
    ;;
  internal)
    DECUPA_CADDY_GLOBAL=""
    DECUPA_CADDY_TLS="tls internal"
    ;;
  off)
    if [ "${DECUPA_EXTERNAL_TLS:-}" != 1 ]; then
      echo "DECUPA_TLS_MODE=off exige docker-compose.external-tls.yml para restringir o HTTP ao loopback" >&2
      exit 2
    fi
    DECUPA_CADDY_GLOBAL="auto_https off"
    DECUPA_CADDY_TLS=""
    DECUPA_CADDY_SITE="http://$DECUPA_DOMAIN"
    DECUPA_CADDY_PROXY_SCHEME="header_up X-Forwarded-Proto https"
    ;;
  *)
    echo "DECUPA_TLS_MODE precisa ser auto, internal ou off" >&2
    exit 2
    ;;
esac

export DECUPA_CADDY_GLOBAL DECUPA_CADDY_TLS DECUPA_CADDY_SITE DECUPA_CADDY_PROXY_SCHEME
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile

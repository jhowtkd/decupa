#!/bin/sh
# Acompanha DECUPA_TLS_MODE também no site do AdScale e chama o entrypoint base.
set -eu

: "${ADSCALE_DOMAIN:?ADSCALE_DOMAIN precisa ser definida}"
: "${ADSCALE_UPSTREAM:?ADSCALE_UPSTREAM precisa ser definida}"
ADSCALE_CADDY_SITE="$ADSCALE_DOMAIN"
ADSCALE_CADDY_TLS=""

case "${DECUPA_TLS_MODE:-auto}" in
  auto) ;;
  internal) ADSCALE_CADDY_TLS="tls internal" ;;
  off) ADSCALE_CADDY_SITE="http://$ADSCALE_DOMAIN" ;;
  *)
    echo "DECUPA_TLS_MODE precisa ser auto, internal ou off" >&2
    exit 2
    ;;
esac

export ADSCALE_CADDY_SITE ADSCALE_CADDY_TLS
exec /bin/sh /usr/local/bin/decupa-caddy-entrypoint.sh

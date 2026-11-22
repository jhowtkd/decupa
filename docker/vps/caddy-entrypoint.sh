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

# Mantém o perfil anterior disponível. Se qualquer campo S3 for definido,
# valida o conjunto antes de permitir que seus valores entrem no Caddyfile.
ADSCALE_S3_IMPORT=""
if [ -n "${ADSCALE_S3_PRIVATE_HOST:-}${ADSCALE_S3_PUBLIC_HOST:-}${S3_PRIVATE_BUCKET:-}${S3_PUBLIC_BUCKET:-}" ]; then
  fail_s3() { echo "ERRO: configure dois hosts DNS distintos, dois buckets S3 distintos e TLS auto ou internal." >&2; exit 2; }
  valid_host() {
    [ "${#1}" -le 253 ] && printf '%s\n' "$1" |
      grep -Eq '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
  }
  valid_bucket() {
    [ "${#1}" -ge 3 ] && [ "${#1}" -le 63 ] && printf '%s\n' "$1" |
      grep -Eq '^[a-z0-9][a-z0-9-]+[a-z0-9]$'
  }
  # Rejeita espaço, nova linha e outros caracteres que poderiam injetar diretivas.
  case "${ADSCALE_S3_PRIVATE_HOST:-}${ADSCALE_S3_PUBLIC_HOST:-}${S3_PRIVATE_BUCKET:-}${S3_PUBLIC_BUCKET:-}" in
    *[!a-z0-9.-]*) fail_s3 ;;
  esac
  valid_host "$ADSCALE_DOMAIN" && valid_host "${ADSCALE_S3_PRIVATE_HOST:-}" &&
    valid_host "${ADSCALE_S3_PUBLIC_HOST:-}" &&
    valid_bucket "${S3_PRIVATE_BUCKET:-}" && valid_bucket "${S3_PUBLIC_BUCKET:-}" || fail_s3
  [ "$ADSCALE_S3_PRIVATE_HOST" != "$ADSCALE_S3_PUBLIC_HOST" ] &&
    [ "$S3_PRIVATE_BUCKET" != "$S3_PUBLIC_BUCKET" ] &&
    [ "${DECUPA_TLS_MODE:-auto}" != off ] || fail_s3
  ADSCALE_S3_IMPORT="import /etc/caddy/adscale-s3.caddy"
fi

export ADSCALE_CADDY_SITE ADSCALE_CADDY_TLS ADSCALE_S3_IMPORT
exec /bin/sh /usr/local/bin/decupa-caddy-entrypoint.sh

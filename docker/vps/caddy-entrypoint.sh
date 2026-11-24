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
  fail_s3() { printf 'ERRO: %s\n' "$1" >&2; exit 2; }
  valid_host() {
    # grep trabalha por linha. Confere os caracteres do valor inteiro antes da regex.
    case "$1" in
      *[!a-z0-9.-]*) return 1 ;;
    esac
    [ "${#1}" -le 253 ] && printf '%s\n' "$1" |
      grep -Eq '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
  }
  valid_bucket() {
    case "$1" in
      *[!a-z0-9-]*) return 1 ;;
    esac
    [ "${#1}" -ge 3 ] && [ "${#1}" -le 63 ] && printf '%s\n' "$1" |
      grep -Eq '^[a-z0-9][a-z0-9-]+[a-z0-9]$'
  }
  valid_host "$ADSCALE_DOMAIN" || fail_s3 "ADSCALE_DOMAIN precisa ser um hostname DNS válido."
  valid_host "${ADSCALE_S3_PRIVATE_HOST:-}" &&
    valid_host "${ADSCALE_S3_PUBLIC_HOST:-}" || fail_s3 "Os hosts S3 precisam ser hostnames DNS válidos."
  valid_bucket "${S3_PRIVATE_BUCKET:-}" && valid_bucket "${S3_PUBLIC_BUCKET:-}" ||
    fail_s3 "Os buckets S3 precisam ter de 3 a 63 caracteres, com letras minúsculas, números e hífens."
  [ "$ADSCALE_S3_PRIVATE_HOST" != "$ADSCALE_S3_PUBLIC_HOST" ] || fail_s3 "Os hosts S3 precisam ser distintos."
  [ "$S3_PRIVATE_BUCKET" != "$S3_PUBLIC_BUCKET" ] || fail_s3 "Os buckets S3 precisam ser distintos."
  [ "${DECUPA_TLS_MODE:-auto}" != off ] || fail_s3 "O S3 exige DECUPA_TLS_MODE=auto ou internal."
  case "${ADSCALE_S3_VERIFIED_INLINE:-0}" in
    0|1) ;;
    *) fail_s3 "ADSCALE_S3_VERIFIED_INLINE precisa ser 0 ou 1." ;;
  esac
  ADSCALE_S3_IMPORT="import /etc/caddy/adscale-s3.caddy"
fi

export ADSCALE_CADDY_SITE ADSCALE_CADDY_TLS ADSCALE_S3_IMPORT
exec /bin/sh /usr/local/bin/decupa-caddy-entrypoint.sh

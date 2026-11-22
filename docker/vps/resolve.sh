#!/bin/sh
# Lê as variáveis do perfil da VPS do jeito que o Compose as interpreta (aspas,
# comentário na linha, `export`, e o ambiente do shell acima do .env). É a única
# fonte desses valores: os outros scripts de docker/vps não leem o .env por
# conta própria. Roda na raiz da instalação, sem alterar nada.
#   sh docker/vps/resolve.sh          imprime chave=valor, uma por linha
#   sh docker/vps/resolve.sh files    imprime só o COMPOSE_FILE efetivo
#   sh docker/vps/resolve.sh atual    imprime o COMPOSE_FILE que o Compose usa
#                                     hoje, sem acrescentar o perfil da VPS (é a
#                                     configuração a que se volta numa reversão;
#                                     não recusa Tailscale, que não é desta conta)
#    sh docker/vps/resolve.sh sep      imprime o separador de COMPOSE_FILE (":" por padrão)
# O COMPOSE_FILE efetivo é o que o Compose usaria (ambiente, .env ou o padrão
# docker-compose.yml + docker-compose.override.yml) com docker-compose.vps.yml
# acrescentado se ainda não estiver nele. Perfis de GPU e locais ficam como
# estão. Recusa (código 4) a combinação com o perfil Tailscale, que não usa o
# Caddy; qualquer outra falha sai com 1 e mostra a mensagem do Compose.
set -eu

cd "$(dirname "$0")/../.."

if ! envout="$(docker compose config --environment)"; then
  echo "ERRO: o Compose não conseguiu ler a configuração desta instalação (mensagem acima)." >&2
  echo "      Confira o .env, o COMPOSE_FILE e se o Compose aceita 'config --environment'." >&2
  exit 1
fi
# Só as chaves usadas aqui: o resto do ambiente (senhas, chaves) não é guardado.
envout="$(printf '%s\n' "$envout" | grep -E '^(COMPOSE_FILE|COMPOSE_PATH_SEPARATOR|ADSCALE_DOMAIN|ADSCALE_UPSTREAM|ADSCALE_S3_PRIVATE_HOST|ADSCALE_S3_PUBLIC_HOST|DECUPA_DOMAIN|DECUPA_TLS_MODE)=' || true)"
get() { printf '%s\n' "$envout" | sed -n "s/^$1=//p" | tail -n 1; }

sep="$(get COMPOSE_PATH_SEPARATOR)"
sep="${sep:-:}"
files="$(get COMPOSE_FILE)"
if [ -z "$files" ]; then
  files="docker-compose.yml"
  [ ! -f docker-compose.override.yml ] || files="$files${sep}docker-compose.override.yml"
fi

if [ "${1:-}" = sep ]; then
  printf '%s\n' "$sep"
  exit 0
fi

if [ "${1:-}" = atual ]; then
  printf '%s\n' "$files"
  exit 0
fi

has_vps=0
has_tailscale=0
old_ifs="$IFS"
IFS="$sep"
set -f
for f in $files; do
  case "${f##*/}" in
    docker-compose.vps.yml) has_vps=1 ;;
    docker-compose.tailscale.yml) has_tailscale=1 ;;
  esac
done
set +f
IFS="$old_ifs"
[ "$has_vps" = 1 ] || files="$files${sep}docker-compose.vps.yml"

refuse_tailscale() {
  echo "ERRO: o perfil Tailscale não combina com o perfil da VPS." >&2
  echo "      O Tailscale desliga o Caddy (profiles: [caddy]) e este perfil existe para o Caddy" >&2
  echo "      atender o AdScale. Tire docker-compose.tailscale.yml do COMPOSE_FILE ou não ative a VPS." >&2
  exit 4
}
[ "$has_tailscale" = 0 ] || refuse_tailscale

# Confere o conjunto efetivo no Compose: ele carrega os arquivos e lista os
# serviços. Pega também um perfil Tailscale com outro nome de arquivo.
if ! services="$(COMPOSE_FILE="$files" COMPOSE_PATH_SEPARATOR="$sep" docker compose config --services)"; then
  echo "ERRO: o Compose não carregou COMPOSE_FILE=$files (mensagem acima)." >&2
  exit 1
fi
if printf '%s\n' "$services" | grep -qx tailscale; then
  refuse_tailscale
fi

if [ "${1:-}" = files ]; then
  printf '%s\n' "$files"
  exit 0
fi

adscale_domain="$(get ADSCALE_DOMAIN)"
adscale_upstream="$(get ADSCALE_UPSTREAM)"
decupa_domain="$(get DECUPA_DOMAIN)"
tls_mode="$(get DECUPA_TLS_MODE)"
# Mesmos padrões do compose: ${VAR:-padrão} também troca valor vazio.
printf 'files=%s\n' "$files"
printf 'sep=%s\n' "$sep"
printf 'adscale_domain=%s\n' "${adscale_domain:-adscaleapp.com}"
printf 'adscale_upstream=%s\n' "${adscale_upstream:-app:3000}"
printf 'decupa_domain=%s\n' "${decupa_domain:-localhost}"
printf 'tls_mode=%s\n' "${tls_mode:-auto}"
printf 's3_private_host=%s\n' "$(get ADSCALE_S3_PRIVATE_HOST)"
printf 's3_public_host=%s\n' "$(get ADSCALE_S3_PUBLIC_HOST)"

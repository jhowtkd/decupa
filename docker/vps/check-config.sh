#!/bin/sh
# Confere, ANTES de recriar o proxy, a configuração completa que o Caddy vai
# carregar. Roda na raiz da instalação, sem alterar nada, com o perfil da VPS
# ativo ou não no .env. Sai com 0 só se tudo passar; qualquer falha deixa o
# `docker compose up` encadeado depois dele sem rodar. Passos:
#   1. variáveis e COMPOSE_FILE como o Compose os interpreta (resolve.sh), com
#      o perfil da VPS acrescentado e o Tailscale recusado;
#   2. a rede adscale_default existe;
#   3. `caddy validate` no próprio serviço caddy, com as mesmas variáveis e
#      montagens (inclusive de outros arquivos do COMPOSE_FILE, como um volume
#      de certificados), num contêiner descartável sem portas. O armazenamento
#      do Caddy (/data e /config) é trocado por volumes anônimos: o validate
#      escreve nele (CA local) e a instalação em uso não pode ser tocada;
#   4. na configuração adaptada, a rota de cada produto (Decupa e AdScale) tem
#      o domínio uma única vez, o destino esperado e os timeouts de 30 minutos.
# Antes disso, avisa (sem barrar) se o Caddyfile ainda tem um bloco do roteiro
# antigo do AdScale: o do domínio final o Caddy recusa no passo 3; o legado
# (adscale.45-81-6-225.sslip.io) não duplica nada e seguiria no ar.
#
#   sh docker/vps/check-config.sh --atual
# confere só a volta: valida no Caddy a configuração que o Compose usa HOJE (o
# COMPOSE_FILE do .env ou do shell, sem acrescentar o perfil da VPS), com as
# mesmas montagens. Serve para provar que uma reversão deixou o disco válido
# antes de recriar o proxy. Não confere rotas nem o AdScale.
set -eu

cd "$(dirname "$0")/../.."

if [ "${1:-}" = atual ] || [ "${1:-}" = --atual ]; then
  echo "1/2 configuração atual do Compose"
  files="$(sh docker/vps/resolve.sh atual)" || exit 1
  echo "    COMPOSE_FILE=$files (sem acrescentar o perfil da VPS)"
  echo "2/2 validação completa no Caddy"
  err="$(mktemp)"
  trap 'rm -f "$err"' EXIT
  docker compose run --rm --no-deps -T -v /data -v /config \
    -v "$PWD/docker/vps/adapt-in-container.sh:/adapt.sh:ro" \
    --entrypoint sh caddy /adapt.sh atual > /dev/null 2> "$err" || {
    cat "$err" >&2
    echo "ERRO: o Caddy não validou a configuração atual (nada foi recriado)." >&2
    exit 1
  }
  echo "    configuração válida"
  echo "OK (só a validação do Caddy: rotas e AdScale não foram conferidos neste modo)"
  exit 0
fi

echo "1/4 variáveis e arquivos do Compose"
r="$(sh docker/vps/resolve.sh)" || exit 1
field() { printf '%s\n' "$r" | sed -n "s/^$1=//p"; }
files="$(field files)"
sep="$(field sep)"
domain="$(field adscale_domain)"
upstream="$(field adscale_upstream)"
decupa_domain="$(field decupa_domain)"
s3_private="$(field s3_private_host)"
s3_public="$(field s3_public_host)"
export COMPOSE_FILE="$files"
export COMPOSE_PATH_SEPARATOR="$sep"
echo "    COMPOSE_FILE=$files"
echo "    AdScale: $domain -> $upstream; Decupa: $decupa_domain"
# Bloco do roteiro antigo ainda no Caddyfile? Só avisa: o que importa de fato é o
# que o Caddy disser no passo 3 e o que a rota conferir no passo 4.
rm_out="$(sh docker/vps/remove-manual-block.sh --check Caddyfile 2>&1)" && rm_rc=0 || rm_rc=$?
case "$rm_rc" in
  0) ;;
  10)
    echo "AVISO: o Caddyfile ainda tem bloco(s) do roteiro antigo do AdScale:"
    printf '%s\n' "$rm_out" | sed 's/^/    /'
    echo "    sh docker/vps/remove-manual-block.sh --dry-run mostra o que seria retirado."
    ;;
  *)
    echo "AVISO: não deu para decidir se há bloco do roteiro antigo no Caddyfile (código $rm_rc):"
    printf '%s\n' "$rm_out" | sed 's/^/    /'
    ;;
esac

echo "2/4 rede adscale_default"
docker network inspect adscale_default >/dev/null 2>&1 || {
  echo "ERRO: rede adscale_default não existe; rode sh docker/vps/ensure-adscale-network.sh" >&2
  exit 1
}

echo "3/4 validação completa no Caddy"
out="$(mktemp)"
err="$(mktemp)"
trap 'rm -f "$out" "$err"' EXIT
docker compose run --rm --no-deps -T -v /data -v /config \
  -v "$PWD/docker/vps/adapt-in-container.sh:/adapt.sh:ro" \
  --entrypoint sh caddy /adapt.sh > "$out" 2> "$err" || {
  cat "$err" >&2
  if grep -q 'ambiguous site definition' "$err"; then
    echo "DICA: há dois sites com o mesmo endereço. Se for o bloco manual do roteiro antigo do AdScale," >&2
    echo "      sh docker/vps/remove-manual-block.sh --dry-run mostra o que ele retiraria." >&2
  fi
  if grep -qiE 'no such file|loading certificates' "$err"; then
    echo "DICA: um site referencia um certificado ou arquivo que não está montado no serviço caddy." >&2
    echo "      Monte-o num arquivo do COMPOSE_FILE (volumes do caddy) ou corrija o Caddyfile." >&2
  fi
  echo "ERRO: o Caddy não validou a configuração efetiva (nada foi recriado)." >&2
  exit 1
}
echo "    configuração válida"

echo "4/4 rota de cada produto"
awk -f docker/vps/check-routes.awk -v want=1800000000000 \
  -v d1="$decupa_domain" -v u1="decupa:7788" -v n1="Decupa" \
  -v d2="$domain" -v u2="$upstream" -v n2="AdScale" \
  -v d3="$s3_private" -v d4="$s3_public" -v s3="adscale-seaweed-s3:8333" < "$out" || {
  echo "ERRO: a configuração efetiva não tem as rotas esperadas (nada foi recriado)." >&2
  exit 1
}
echo "OK"

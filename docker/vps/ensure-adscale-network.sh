#!/bin/sh
# Garante a rede adscale_default, que o Caddy do Decupa declara como externa.
# Sem ela o `docker compose up` do Decupa falha, mesmo com o AdScale ausente.
# Se ela já existe (o compose do AdScale a criou), não mexe em nada. Os rótulos
# são os que o Compose coloca na rede default do projeto "adscale", para que o
# AdScale a adote depois sem aviso.
# Antes de criar qualquer coisa, confere a configuração do Compose: numa
# instalação com o perfil Tailscale (que não usa o Caddy) recusa sem criar a rede.
set -eu

cd "$(dirname "$0")/../.."
sh docker/vps/resolve.sh files >/dev/null

NET="${ADSCALE_NETWORK:-adscale_default}"
if docker network inspect "$NET" >/dev/null 2>&1; then
  echo "rede $NET já existe"
else
  docker network create \
    --label com.docker.compose.project=adscale \
    --label com.docker.compose.network=default \
    "$NET" >/dev/null
  echo "rede $NET criada"
fi

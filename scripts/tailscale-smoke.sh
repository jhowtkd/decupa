#!/usr/bin/env bash
# Prova de ponta a ponta do perfil Tailscale, sem chave de uma tailnet real: um
# Headscale descartável faz o papel do control server e um segundo nó pede pela
# rede Tailscale. Confere o que a composição sozinha não mostra: o `tailscale`
# só sobe com o `decupa` saudável, e o serve em espaço de usuário alcança
# `decupa:7788`. O Headscale não emite certificado, então o teste serve os
# handlers de docker/tailscale/serve.json na porta 80, sem HTTPS.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE=(docker compose
  -f "$ROOT/docker-compose.yml"
  -f "$ROOT/docker-compose.tailscale.yml"
  -f "$ROOT/docker/tailscale-smoke/compose.yml"
  -p "decupa-tailscale-smoke-$$")
DOMAIN=decupa.tailnet.test
WORK="$(mktemp -d)"

DECUPA_AUTH_PASSWORD="$(openssl rand -hex 16)"
export DECUPA_AUTH_PASSWORD
export DECUPA_DOMAIN="$DOMAIN"
export DECUPA_VARIANT=cpu
export DECUPA_TAILSCALE_SMOKE_SERVE="$WORK"

cleanup() {
  local status=$?
  set +e
  # Logs antes do `down`, que apaga os containers.
  if ((status != 0)); then
    "${COMPOSE[@]}" logs --no-color
    "${COMPOSE[@]}" ps -a
  fi
  "${COMPOSE[@]}" down -v --remove-orphans
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT

cd "$ROOT"
jq --arg host "$DOMAIN:80" \
  '{TCP: {"80": {HTTP: true}}, Web: {($host): {Handlers: .Web["${TS_CERT_DOMAIN}:443"].Handlers}}}' \
  docker/tailscale/serve.json > "$WORK/serve.json"

"${COMPOSE[@]}" build --pull decupa
"${COMPOSE[@]}" up -d headscale
for attempt in $(seq 1 30); do
  if "${COMPOSE[@]}" exec -T headscale headscale users list >/dev/null 2>&1; then break; fi
  if ((attempt == 30)); then echo "headscale não ficou pronto" >&2; exit 1; fi
  sleep 1
done

"${COMPOSE[@]}" exec -T headscale headscale users create ci >/dev/null
user_id="$("${COMPOSE[@]}" exec -T headscale headscale users list -o json | jq -r '.[0].id')"
DECUPA_TAILSCALE_AUTHKEY="$("${COMPOSE[@]}" exec -T headscale \
  headscale preauthkeys create --user "$user_id" --reusable -e 1h -o json | jq -r '.key')"
export DECUPA_TAILSCALE_AUTHKEY

# O `up` espera o healthcheck do decupa antes de iniciar o tailscale e falha
# se a imagem deixar de ter um.
"${COMPOSE[@]}" up -d tailscale cliente
health="$(docker inspect --format '{{.State.Health.Status}}' "$("${COMPOSE[@]}" ps -q decupa)")"
[[ "$health" == healthy ]] || { echo "decupa com saúde $health" >&2; exit 1; }

node_ip=""
for attempt in $(seq 1 60); do
  node_ip="$("${COMPOSE[@]}" exec -T tailscale tailscale ip -4 2>/dev/null | tr -d '\r' || true)"
  if [[ -n "$node_ip" ]] && "${COMPOSE[@]}" exec -T cliente tailscale ip -4 >/dev/null 2>&1; then break; fi
  if ((attempt == 60)); then echo "os nós não entraram na tailnet" >&2; exit 1; fi
  sleep 1
done
"${COMPOSE[@]}" exec -T tailscale tailscale version
"${COMPOSE[@]}" exec -T tailscale tailscale status

through_tailnet() {
  "${COMPOSE[@]}" exec -T cliente wget -q -T 8 -O - --header "Host: $DOMAIN" "http://$node_ip$1"
}

for attempt in $(seq 1 30); do
  if body="$(through_tailnet /healthz 2>/dev/null)" && [[ "$body" == *'"ok":true'* ]]; then break; fi
  if ((attempt == 30)); then echo "/healthz não respondeu pela tailnet" >&2; exit 1; fi
  sleep 2
done

status="$("${COMPOSE[@]}" exec -T tailscale tailscale serve status)"
echo "$status"
grep -q 'tailnet only' <<<"$status"
grep -q 'http://decupa:7788' <<<"$status"

# /login passa pela conferência de Host: o nome .ts.net do nó precisa valer.
page="$(through_tailnet /login)"
grep -qi '<html' <<<"$page"

echo "tailscale smoke ok: serve alcançou decupa:7788 pela tailnet"

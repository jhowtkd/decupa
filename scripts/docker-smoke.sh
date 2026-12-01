#!/usr/bin/env bash
# Prova caixa-preta do compose: todos os pedidos do produto passam pelo Caddy.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HTTP_PORT="${DECUPA_SMOKE_PORT:-17788}"
HTTPS_PORT=17443
BASE="https://localhost:${HTTPS_PORT}"
PROXY="decupa-smoke-proxy-$$"
BASE_COMPOSE=(docker compose --env-file /dev/null -f "$ROOT/docker-compose.yml" -p "decupa-smoke-$$")
COMPOSE=("${BASE_COMPOSE[@]}" -f "$ROOT/docker-compose.external-tls.yml")
COOKIE="$(mktemp)"
# Senha descartável por execução: não fica no repositório nem vale fora daqui.
SMOKE_PASSWORD="$(openssl rand -hex 16)"
WORK="$(mktemp -d)"
COMPOSE_ENV=(
  DECUPA_AUTH_PASSWORD="$SMOKE_PASSWORD"
  DECUPA_DOMAIN=localhost
  DECUPA_HTTP_PORT="$HTTP_PORT"
  DECUPA_HTTPS_PORT="$HTTPS_PORT"
  DECUPA_ALLOWED_HOSTS="localhost:${HTTPS_PORT},decupa"
  DECUPA_VARIANT=cpu
)

# Disco do runner e tamanho da imagem: o upload do produto recusa envio com
# menos de 15 GiB livres (507), então o log precisa dizer quanto sobrou e o que
# ocupa o espaço, em vez de só o status HTTP.
disk_report() {
  {
    echo "smoke: disco ($1)"
    df -h / || true
    docker system df || true
  } >&2
}

cleanup() {
  local status=$?
  set +e
  # Logs e o histórico do healthcheck antes do `down`, que apaga os containers.
  if ((status != 0)); then
    disk_report "na falha"
    env "${COMPOSE_ENV[@]}" "${COMPOSE[@]}" exec -T decupa df -B1 /data/media >&2
    env "${COMPOSE_ENV[@]}" "${COMPOSE[@]}" logs --no-color
    docker logs "$PROXY"
    for container in $(env "${COMPOSE_ENV[@]}" "${COMPOSE[@]}" ps -aq); do
      docker inspect --format '{{.Name}} {{json .State.Health}}' "$container"
    done
  fi
  docker rm -f "$PROXY" >/dev/null 2>&1
  env "${COMPOSE_ENV[@]}" "${COMPOSE[@]}" down --remove-orphans
  rm -f "$COOKIE"
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT

https() { curl --noproxy '*' --cacert "$WORK/ca.crt" "$@"; }

# Chamada da API do produto: registra o status de cada passo e, quando falha,
# o corpo da resposta, para o log do CI dizer qual pedido quebrou e por quê.
api() {
  local label="$1"; shift
  local out status body
  out="$(https --silent --show-error -w '\n%{http_code}' "$@")"
  status="${out##*$'\n'}"
  body="${out%$'\n'*}"
  echo "smoke: $label -> HTTP $status" >&2
  if ((status < 200 || status >= 400)); then
    echo "smoke: $label corpo: ${body:0:2000}" >&2
    return 22
  fi
  printf '%s' "$body"
}

cd "$ROOT"
env -u DECUPA_TLS_MODE "${COMPOSE_ENV[@]}" "${BASE_COMPOSE[@]}" config --format json |
  jq -e '.services.caddy | .environment.DECUPA_TLS_MODE == "auto" and
    ([.ports[].target] | sort) == [80,443] and all(.ports[]; .host_ip == null)' >/dev/null
env "${COMPOSE_ENV[@]}" "${COMPOSE[@]}" config --format json |
  jq -e --arg port "$HTTP_PORT" '.services.caddy |
    .environment.DECUPA_TLS_MODE == "off" and (.ports | length == 1 and
    .[0].host_ip == "127.0.0.1" and .[0].target == 80 and .[0].published == $port)' >/dev/null
disk_report "antes do build"
env "${COMPOSE_ENV[@]}" "${COMPOSE[@]}" build --pull decupa
disk_report "depois do build"
docker image inspect decupa:cpu --format 'smoke: imagem decupa:cpu {{.Size}} bytes' >&2 || true
docker history --format 'smoke: camada {{.Size}} {{.CreatedBy}}' decupa:cpu | cut -c1-150 | head -12 >&2 || true
env "${COMPOSE_ENV[@]}" "${COMPOSE[@]}" up -d

cat > "$WORK/Caddyfile" <<EOF
{
  admin off
  auto_https disable_redirects
  skip_install_trust
}
https://localhost:$HTTPS_PORT {
  bind 127.0.0.1
  tls internal
  reverse_proxy 127.0.0.1:$HTTP_PORT
}
EOF
docker run -d --rm --network host --name "$PROXY" \
  -v "$WORK/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine >/dev/null

for attempt in $(seq 1 60); do
  if docker cp "$PROXY:/data/caddy/pki/authorities/local/root.crt" "$WORK/ca.crt" 2>/dev/null \
    && https --fail --silent "$BASE/healthz" >/dev/null; then break; fi
  if ((attempt == 60)); then echo "healthz não ficou pronto" >&2; exit 1; fi
  sleep 2
done

headers="$WORK/root.headers"
status="$(https --silent --show-error --max-redirs 0 -D "$headers" -o /dev/null -w '%{http_code}' -H 'Accept: text/html' "$BASE/")"
[[ "$status" == 302 ]] || { echo "Raiz sem sessão respondeu $status" >&2; exit 1; }
grep -qi '^location: /login' "$headers"

status="$(https --silent --show-error --max-redirs 0 -D "$WORK/login.headers" -o /dev/null \
  -c "$COOKIE" -H "Origin: $BASE" -H 'Content-Type: application/json' \
  --data "{\"senha\":\"$SMOKE_PASSWORD\",\"nome\":\"Smoke\"}" -w '%{http_code}' "$BASE/login")"
[[ "$status" == 303 ]] || { echo "login respondeu $status" >&2; exit 1; }
grep -qiE '^set-cookie: decupa_session=.*; Secure([;[:space:]]|$)' "$WORK/login.headers"

created="$(api "POST /project/new" -b "$COOKIE" -H 'Content-Type: application/json' \
  --data '{"nome":"Projeto Smoke","fluxo":"montagem"}' "$BASE/project/new")"
project_id="$(node -e 'console.log(JSON.parse(process.argv[1]).id)' "$created")"
project_url="${BASE}/projects/${project_id}/"
api "GET projeto" -b "$COOKIE" "$project_url" >/dev/null

# O fixture é criado dentro da imagem para não depender de FFmpeg no host.
env "${COMPOSE_ENV[@]}" "${COMPOSE[@]}" exec -T decupa \
  ffmpeg -v error -y -f lavfi -i testsrc=size=32x24:rate=5:duration=1 \
  -f lavfi -i sine=frequency=440:duration=1 -c:v libx264 -pix_fmt yuv420p \
  -c:a aac -shortest /tmp/decupa-smoke.mp4
env "${COMPOSE_ENV[@]}" "${COMPOSE[@]}" cp decupa:/tmp/decupa-smoke.mp4 "$WORK/fixture.mp4"

size="$(wc -c < "$WORK/fixture.mp4")"
upload="$(api "POST /api/uploads" -b "$COOKIE" -H 'Content-Type: application/json' \
  --data "{\"nome\":\"fixture.mp4\",\"tamanho\":$size}" "$BASE/api/uploads")"
upload_id="$(node -e 'console.log(JSON.parse(process.argv[1]).id)' "$upload")"
last=$((size - 1))
published="$(api "PATCH /api/uploads/:id" -b "$COOKIE" -X PATCH \
  -H "Content-Range: bytes 0-${last}/${size}" --data-binary "@$WORK/fixture.mp4" \
  "$BASE/api/uploads/$upload_id")"
media_id="$(node -e 'console.log(JSON.parse(process.argv[1]).mediaId)' "$published")"

revision="$(api "GET project" -b "$COOKIE" "${project_url}project" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).project.revision))')"
added="$(api "POST project/media" -b "$COOKIE" -H 'Content-Type: application/json' \
  --data "{\"baseRevision\":$revision,\"mediaId\":\"$media_id\"}" \
  "${project_url}project/media")"
source_id="$(node -e 'console.log(JSON.parse(process.argv[1]).source.id)' "$added")"

range_headers="$WORK/range.headers"
status="$(https --fail --silent --show-error -D "$range_headers" -o "$WORK/range.bin" \
  -b "$COOKIE" -H 'Range: bytes=0-15' -w '%{http_code}' \
  "${project_url}project/media/${source_id}")"
[[ "$status" == 206 ]] || { echo "Range respondeu $status" >&2; exit 1; }
grep -qi '^content-range: bytes 0-15/' "$range_headers"
[[ "$(wc -c < "$WORK/range.bin")" -eq 16 ]]

echo "Docker smoke passou: healthz, login HTTPS com cookie Secure, Projeto, upload e Range 206."

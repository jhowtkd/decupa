#!/usr/bin/env bash
# Linux, Docker Compose v2, Node 22 e npm. Usa redes e credenciais descartáveis.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
project="decupa-s3-smoke-$$"
cd "$work"
export DECUPA_AUTH_PASSWORD=smoke-only DECUPA_DOMAIN=decupa.test DECUPA_TLS_MODE=internal
export ADSCALE_DOMAIN=adscaleapp.com ADSCALE_S3_PRIVATE_HOST=upload.adscaleapp.com ADSCALE_S3_PUBLIC_HOST=assets.adscaleapp.com
export S3_PRIVATE_BUCKET=adscale-private S3_PUBLIC_BUCKET=adscale-public
export ADSCALE_S3_VERIFIED_INLINE=0
export COMPOSE_FILE=docker-compose.yml:fixtures.yml
export COMPOSE_PROJECT_NAME="$project"
adscale_network=""
winefolio_network=""
cleanup() {
  docker compose -f docker-compose.yml -f fixtures.yml -f docker-compose.vps.yml --profile echo down -v >/dev/null 2>&1 || true
  [ -z "$winefolio_network" ] || docker network rm "$winefolio_network" >/dev/null
  [ -z "$adscale_network" ] || docker network rm "$adscale_network" >/dev/null
  rm -rf "$work"
}
trap cleanup EXIT
for network in adscale_default winefolio_default; do
  if docker network inspect "$network" >/dev/null 2>&1; then
    echo "A rede $network já existe. Use um motor Docker descartável." >&2
    exit 2
  fi
done
adscale_network="$(docker network create adscale_default)"
winefolio_network="$(docker network create winefolio_default)"
cp -r "$root/docker" .
cp "$root"/{Caddyfile,docker-compose.yml,docker-compose.vps.yml} .
cp "$root/scripts/vps-s3-smoke.mjs" .

sed -i '1a\	local_certs' Caddyfile
cat >> Caddyfile <<'CADDY'
bacofolio.test {
	tls internal
	log
	reverse_proxy winefolio-web:3000
}
adscaleapp.com {
	reverse_proxy app:3000
}
CADDY
cat > fixtures.yml <<'YAML'
services:
  caddy:
    depends_on: !reset {}
    logging: {driver: json-file}
    ports: !override ["127.0.0.1::443"]
    networks: [default, adscale, winefolio]
    pids_limit: 200
  decupa:
    build: !reset null
    image: node:22-alpine
    command: ["node", "-e", "require('node:http').createServer((q,r)=>r.end('decupa')).listen(7788)"]
    pids_limit: 200
  winefolio-web:
    image: node:22-alpine
    networks: [winefolio]
    command: ["node", "-e", "require('node:http').createServer((q,r)=>r.end('winefolio')).listen(3000)"]
    pids_limit: 200
  app:
    image: node:22-alpine
    networks: [adscale]
    command: ["node", "-e", "require('node:http').createServer((q,r)=>{if(q.url === '/browser-session')r.setHeader('Set-Cookie','__Host-decupa-smoke=fixture; Secure; HttpOnly; Path=/; SameSite=Lax');r.end(q.url === '/api/inngest' ? 'inngest' : 'adscale')}).listen(3000)"]
    pids_limit: 200
  seaweed:
    image: docker.io/chrislusf/seaweedfs@sha256:4b42c212543a0acd4c0e675215ecdcaf62a186ef98def76c7e12701871222d15
    command: ["server", "-ip=seaweed", "-ip.bind=0.0.0.0", "-dir=/data", "-master.volumeSizeLimitMB=1024", "-volume.max=8", "-s3", "-s3.config=/run/s3.json", "-s3.iam=false", "-s3.allowedOrigins=https://adscaleapp.com", "-s3.externalUrl=https://upload.adscaleapp.com"]
    environment:
      WEED_MASTER_VOLUME_GROWTH_COPY_1: "1"
    volumes: ["./s3.json:/run/s3.json:ro"]
    ports: ["127.0.0.1::8333"]
    networks:
      adscale:
        aliases: [adscale-seaweed-s3]
    pids_limit: 200
  echo:
    profiles: [echo]
    image: node:22-alpine
    command: ["node", "/run/s3-upstream.cjs"]
    volumes: ["./s3-upstream.cjs:/run/s3-upstream.cjs:ro"]
    networks:
      adscale:
        aliases: [adscale-seaweed-s3]
    pids_limit: 200
networks:
  adscale:
    name: adscale_default
    external: true
  winefolio:
    name: winefolio_default
    external: true
YAML
cat > s3-upstream.cjs <<'JS'
const { createServer } = require("node:http");
createServer((req, res) => {
  res.setHeader("Set-Cookie", "UPSTREAM_COOKIE_CANARY");
  res.setHeader("Set-Cookie2", "UPSTREAM_COOKIE_CANARY");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Content-Security-Policy", "default-src *");
  res.setHeader("X-Content-Type-Options", "fixture");

  const path = req.url.split("?")[0];
  const status = path.match(/\/smoke-status\/(302|304|403|416|500)$/)?.[1];
  if (status) {
    res.statusCode = Number(status);
    if (status === "302") res.setHeader("Location", req.headers["x-smoke-redirect-to"]);
    if (status === "416") res.setHeader("Content-Range", "bytes */10");
    if (res.statusCode >= 400) {
      res.setHeader("Content-Type", "text/html");
      res.setHeader("Content-Disposition", "inline");
      res.end('<p>Fixture HTML</p><svg xmlns="http://www.w3.org/2000/svg"></svg>');
    } else {
      res.end();
    }
    return;
  }
  if (path.endsWith("/legacy/generic.html")) res.setHeader("Content-Type", "application/octet-stream");
  res.end(JSON.stringify({
    host: req.headers.host, uri: req.url, cookie: req.headers.cookie ?? null,
    authorization: req.headers.authorization ?? null, range: req.headers.range ?? null,
  }));
}).listen(8333);
JS
cat > s3.json <<'JSON'
{"identities":[
  {"name":"bootstrap","credentials":[{"accessKey":"smoke-admin","secretKey":"smoke-bootstrap-only"}],"actions":["Admin"]},
  {"name":"test-app","credentials":[{"accessKey":"SMOKE_ACCESS_CANARY","secretKey":"smoke-app-only"}],"actions":["Read:adscale-private","Write:adscale-private","Read:adscale-public","Write:adscale-public"]},
  {"name":"anonymous","actions":["Read:adscale-public"]}
]}
JSON

# SDK do AdScale #829 e Playwright na mesma versão da suíte E2E do Decupa.
npm install --silent --ignore-scripts --no-save --no-package-lock \
  @aws-sdk/client-s3@3.1037.0 @aws-sdk/s3-request-presigner@3.1037.0 playwright@1.64.1
npx --no-install playwright install --only-shell chromium
docker compose up -d decupa winefolio-web app seaweed
export S3_DIRECT_PORT="$(docker compose port seaweed 8333 | sed 's/.*://')"
sh docker/vps/remove-manual-block.sh
sh docker/vps/check-config.sh
expect_preflight_error() {
  local diagnosis="$1" output
  shift
  if output="$(env "$@" sh docker/vps/check-config.sh 2>&1)"; then
    printf 'O preflight não rejeitou a configuração. Esperava: %s\n' "$diagnosis" >&2
    exit 1
  fi
  if ! grep -Fxq "$diagnosis" <<< "$output"; then
    printf 'O preflight falhou por outra causa. Esperava: %s\n%s\n' "$diagnosis" "$output" >&2
    exit 1
  fi
}
expect_preflight_error "ERRO: ADSCALE_DOMAIN precisa ser um hostname DNS válido." ADSCALE_DOMAIN=$'adscaleapp.com\n'
expect_preflight_error "ERRO: Os hosts S3 precisam ser distintos." ADSCALE_S3_PUBLIC_HOST="$ADSCALE_S3_PRIVATE_HOST"
expect_preflight_error "ERRO: Os buckets S3 precisam ter de 3 a 63 caracteres, com letras minúsculas, números e hífens." S3_PRIVATE_BUCKET=invalid/private
expect_preflight_error "ERRO: O S3 exige DECUPA_TLS_MODE=auto ou internal." DECUPA_TLS_MODE=off
expect_preflight_error "ERRO: ADSCALE_S3_VERIFIED_INLINE precisa ser 0 ou 1." ADSCALE_S3_VERIFIED_INLINE=true
printf 'COMPOSE_FILE=%s\n' "$COMPOSE_FILE" > compose-file.pre-adscale
printf 'COMPOSE_FILE=%s\n' "$(sh docker/vps/resolve.sh files)" > .env
unset COMPOSE_FILE
docker compose up -d --no-deps --force-recreate caddy

proxy_test() {
  export CADDY_PORT="$(docker compose port caddy 443 | sed 's/.*://')"
  for attempt in {1..20}; do
    if docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt "$work/root.crt" >/dev/null 2>&1; then break; fi
    if [ "$attempt" = 20 ]; then echo "CA interna indisponível." >&2; return 1; fi
    sleep 0.5
  done
  node vps-s3-smoke.mjs "$1"
}
proxy_test setup
proxy_test browser
docker logs "$(docker compose ps -q caddy)" > caddy.log 2>&1
old_caddy="$(docker compose ps -q caddy)"
export ADSCALE_S3_VERIFIED_INLINE=1
docker compose up -d --no-deps --force-recreate caddy
[ "$(docker compose ps -q caddy)" != "$old_caddy" ]
proxy_test verify
# Registro Inngest continua acessível somente via rede interna. Aqui o app é
# um eco HTTP; a execução real do worker fica no aceite do AdScale.
docker compose exec -T app node -e "fetch('http://app:3000/api/inngest',{method:'PUT'}).then(async r=>{if(await r.text()!=='inngest')process.exit(1)}).catch(()=>process.exit(1))"
docker compose stop seaweed
proxy_test failure
docker compose --profile echo up -d echo
proxy_test cookies

docker logs "$(docker compose ps -q caddy)" >> caddy.log 2>&1
grep -q 'http.log.access' caddy.log || { echo "O ensaio não capturou os logs de acesso." >&2; exit 1; }
if grep -Eq 'SMOKE_ACCESS_CANARY|UPSTREAM_COOKIE_CANARY|BROWSER_COOKIE_CANARY|AUTH_HEADER_CANARY|X-Amz-(Signature|Credential)' caddy.log; then
  echo 'O log do proxy contém informações sensíveis da requisição sintética.' >&2
  exit 1
fi

sh docker/vps/restore-manual-block.sh
# O bloco anterior ao perfil não tinha o bloqueio. Preserva-o na volta.
sed -i '/^adscaleapp\.com {$/a\	@inngest path /api/inngest /api/inngest/*\n	respond @inngest 404' Caddyfile
sh docker/vps/revert-compose-file.sh
sh docker/vps/check-config.sh --atual
docker compose up -d --no-deps --force-recreate caddy
proxy_test rollback
echo 'Smoke S3 do proxy compartilhado passou.'

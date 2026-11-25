#!/usr/bin/env bash
# Regressão do perfil da VPS (docker-compose.vps.yml e docker/vps/*): o Caddy do
# Decupa também atende o AdScale. Roda tudo numa cópia descartável da instalação,
# com um eco HTTP no lugar do Decupa e outro no lugar do AdScale, e registra cada
# chamada ao Docker para provar que uma falha interrompe a cadeia ANTES do `up`.
# Não toca em instalação nenhuma: cria e remove a sua própria rede adscale_default
# (por isso recusa rodar se ela já existir).
#
#   bash scripts/vps-smoke.sh
#
# Precisa de docker com compose, openssl, curl e das imagens caddy:2-alpine e
# node:22-alpine. VPS_SMOKE_PIDS_LIMIT=200 limita processos por contêiner (motores
# rootless que pedem isso). VPS_SMOKE_HTTPS_PORT/VPS_SMOKE_HTTP_PORT fixam as portas (padrão: livres, sorteadas).
# O `up` dos cenários de GPU/Tailscale é simulado: o shim só o registra.
# Seções 3b/3c: migração do bloco manual com o host legado (sslip), o domínio final
# ou os dois, e a recolocação do bloco. Seção 8: ativação que falha (antes do up e
# no up, com porta ocupada de verdade) e a volta pelos passos do documento.
set -Euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
free_port() { # porta aleatória de 30000 a 39999 em que ninguém escuta em 127.0.0.1
  local p i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    p=$((30000 + RANDOM % 10000))
    (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null || { echo "$p"; return 0; }
  done
  return 1
}
HTTPS_PORT="${VPS_SMOKE_HTTPS_PORT:-$(free_port)}"
HTTP_PORT="${VPS_SMOKE_HTTP_PORT:-$(free_port)}"
PROJECT="decupa-vpssmoke"
ADSCALE_PROJECT="adscale"
REAL_DOCKER="$(command -v docker)"
WORK="$(mktemp -d)"
INST="$WORK/inst"
SHIM="$WORK/shim"
export DOCKER_LOG="$WORK/docker-calls.log"
export REAL_DOCKER
FAILS=0
PASSES=0

ok() { PASSES=$((PASSES + 1)); echo "ok    - $*"; }
bad() { FAILS=$((FAILS + 1)); echo "FALHA - $*"; }
check() { # descrição, comando...
  local d="$1"; shift
  if "$@" >/dev/null 2>&1; then ok "$d"; else bad "$d"; fi
}
section() { echo; echo "### $*"; }

if "$REAL_DOCKER" network inspect adscale_default >/dev/null 2>&1; then
  echo "A rede adscale_default já existe neste motor Docker; este teste cria e remove a sua." >&2
  echo "Rode-o num motor sem AdScale (ou remova a rede se for sobra de teste)." >&2
  rm -rf "$WORK"
  exit 2
fi

cleanup() {
  local status=$?
  set +e
  cd "$INST" 2>/dev/null && {
    COMPOSE_FILE="$(sh docker/vps/resolve.sh files 2>/dev/null || echo docker-compose.yml)" \
      "$REAL_DOCKER" compose -p "$PROJECT" down -v --remove-orphans >/dev/null 2>&1
  }
  "$REAL_DOCKER" compose -p "$ADSCALE_PROJECT" -f "$WORK/adscale/compose.yml" down -v >/dev/null 2>&1
  "$REAL_DOCKER" rm -f vpssmoke-busy vpssmoke-other >/dev/null 2>&1
  # O que o `down` deixar para trás (só deste teste: rótulos dos dois projetos).
  for p in "$PROJECT" "$ADSCALE_PROJECT"; do
    ids="$("$REAL_DOCKER" ps -aq --filter "label=com.docker.compose.project=$p")"
    [ -z "$ids" ] || "$REAL_DOCKER" rm -f $ids >/dev/null 2>&1
  done
  "$REAL_DOCKER" network rm adscale_default "${PROJECT}_default" outro_default >/dev/null 2>&1
  for v in $("$REAL_DOCKER" volume ls -q --filter "label=com.docker.compose.project=$PROJECT"); do
    "$REAL_DOCKER" volume rm "$v" >/dev/null 2>&1
  done
  if [ -n "${wine_container:-}" ]; then "$REAL_DOCKER" rm -f "$wine_container" >/dev/null; fi
  "$REAL_DOCKER" network rm "$WINE_NET_ID" >/dev/null
  rm -rf "$WORK"
  exit "$status"
}
# O ID identifica exclusivamente a rede criada por esta execução.
WINE_NET_ID="$("$REAL_DOCKER" network create winefolio_default)" || { rm -rf "$WORK"; exit 2; }
trap cleanup EXIT

# ---------------------------------------------------------------- preparação
mkdir -p "$INST/docker" "$SHIM" "$WORK/adscale"
cp "$ROOT"/Caddyfile "$ROOT"/docker-compose.yml "$ROOT"/docker-compose.gpu.yml \
  "$ROOT"/docker-compose.tailscale.yml "$ROOT"/docker-compose.vps.yml "$INST/"
cp "$ROOT"/docker/caddy-entrypoint.sh "$INST/docker/"
cp -r "$ROOT"/docker/vps "$INST/docker/vps"
cp -r "$ROOT"/docker/tailscale "$INST/docker/tailscale"
cp "$ROOT"/Caddyfile "$WORK/Caddyfile.base"

# Eco no lugar do Decupa (a imagem real tem GBs) e do AdScale.
cat > "$INST/docker-compose.smoke.yml" <<'EOF'
services:
  decupa:
    build: !reset null
    image: node:22-alpine
    init: false
    command: ["node","-e","require('http').createServer((q,r)=>{r.setHeader('content-type','text/plain');r.end('DECUPA host='+q.headers.host+'\\n')}).listen(7788,'0.0.0.0')"]
    healthcheck:
      test: ["CMD","wget","-qO-","http://127.0.0.1:7788/"]
      interval: 2s
      timeout: 2s
      retries: 20
    environment: !override {}
    volumes: !reset []
  caddy:
    # Motores rootless sem timers do systemd não rodam o healthcheck: o Caddy
    # espera o eco só iniciar, não ficar "healthy". Simplificação do teste.
    depends_on: !override
      decupa:
        condition: service_started
EOF
cat > "$WORK/adscale/compose.yml" <<'EOF'
name: adscale
services:
  app:
    image: node:22-alpine
    init: false
    command: ["node","-e","require('http').createServer((q,r)=>{r.setHeader('content-type','text/plain');r.end('ADSCALE host='+q.headers.host+'\\n')}).listen(3000,'0.0.0.0')"]
EOF
EXTRA=""
if [ -n "${VPS_SMOKE_PIDS_LIMIT:-}" ]; then
  cat > "$INST/docker-compose.pids.yml" <<EOF
services:
  decupa: { pids_limit: ${VPS_SMOKE_PIDS_LIMIT} }
  caddy: { pids_limit: ${VPS_SMOKE_PIDS_LIMIT} }
EOF
  EXTRA=":docker-compose.pids.yml"
fi
# Um volume de certificados que só um arquivo local do COMPOSE_FILE monta.
cat > "$INST/docker-compose.certs.yml" <<'EOF'
services:
  caddy:
    volumes:
      - ./certs:/certs:ro
EOF
mkdir -p "$INST/certs"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 \
  -subj "/CN=tls-site.test" -keyout "$INST/certs/a.key" -out "$INST/certs/a.pem" >/dev/null 2>&1

# Shim do docker: registra cada chamada (com o COMPOSE_FILE de cada `compose`),
# pode simular falha em `network create` e pode registrar sem executar o `up`.
cat > "$SHIM/docker" <<'EOF'
#!/bin/sh
{
  echo "docker $*"
  [ "${1:-}" != compose ] || echo "  [COMPOSE_FILE=${COMPOSE_FILE:-}]"
} >> "$DOCKER_LOG"
if [ "${FAKE_FAIL_NETWORK:-}" = 1 ] && [ "${1:-}" = network ] && [ "${2:-}" = create ]; then
  echo "falha simulada em network create" >&2
  exit 1
fi
if [ "${FAKE_UP:-}" = 1 ] && [ "${1:-}" = compose ]; then
  for a in "$@"; do
    [ "$a" != up ] || { echo "(up simulado: só registrado)" >&2; exit 0; }
  done
fi
exec "$REAL_DOCKER" "$@"
EOF
chmod +x "$SHIM/docker"
export PATH="$SHIM:$PATH"

write_env() { # linhas do .env na própria entrada padrão
  cat > "$INST/.env"
}
base_env() { # COMPOSE_FILE (já com aspas se quiser) e extras
  cat <<EOF
DECUPA_AUTH_PASSWORD=smoke-sem-uso-$$
DECUPA_DOMAIN=decupa.test
DECUPA_TLS_MODE=internal
DECUPA_HTTP_PORT=$HTTP_PORT
DECUPA_HTTPS_PORT=$HTTPS_PORT
COMPOSE_PROJECT_NAME=$PROJECT
EOF
}
calls() { grep -cE "$1" "$DOCKER_LOG" || true; }
ups() { calls '^docker compose( .*)? up( |$)'; }
reset_log() { : > "$DOCKER_LOG"; }
show_calls() { # chamadas ao docker desde o último reset_log (sem as de `config`)
  echo "    chamadas ao docker (em ordem):"
  grep -E '^docker' "$DOCKER_LOG" | grep -vE '^docker compose( .*)? config' \
    | sed -e 's|-v [^ ]*adapt-in-container.sh:/adapt.sh:ro|-v .../adapt.sh|' -e 's/^/      /' | cut -c1-170
  [ "$(ups)" = 0 ] && echo "      (nenhum 'compose up' na lista)"
}
# Cola o bloco do documento (o que o operador cola) e devolve o código de saída.
doc_chain() {
  awk 'BEGIN{RS="```"} NR%2==0 && /check-config\.sh/ && /compose up|"\$files"/ {sub(/^[a-z]*\n/,""); print; exit}' \
    "$ROOT/docs/implantacao-docker.md" > "$WORK/chain.bash"
  [ -s "$WORK/chain.bash" ] || { echo "bloco da cadeia não achado no documento" >&2; return 99; }
  (cd "$INST" && timeout 300 bash -s < "$WORK/chain.bash")
}
# Roda, no INST, o bloco cercado do documento cujo texto é EXATAMENTE o dado
# (é o que o operador cola). Falha com 99 se o documento não tem esse bloco.
doc_run() {
  local want="$1"
  WANT="$want" awk 'BEGIN{RS="```"; want=ENVIRON["WANT"]} NR%2==0 { sub(/^[a-z]*\n/,""); sub(/\n+$/,""); if ($0 == want) { print $0; found=1; exit } } END{ exit !found }' \
    "$ROOT/docs/implantacao-docker.md" > "$WORK/block.bash" || { echo "bloco do documento não achado: $want" >&2; return 99; }
  (cd "$INST" && timeout 300 bash -s < "$WORK/block.bash")
}
volume_entries() {
  "$REAL_DOCKER" run --rm ${VPS_SMOKE_PIDS_LIMIT:+--pids-limit "$VPS_SMOKE_PIDS_LIMIT"} \
    -v "${PROJECT}_caddy-data:/d" node:22-alpine sh -c 'find /d | wc -l' 2>/dev/null | tr -d ' \r'
}
get_host() { # host porta -> corpo
  curl -sk --max-time 10 --resolve "$1:$2:127.0.0.1" "https://$1:$2/x" 2>/dev/null
}

cd "$INST"
# Caddyfile do operador: o base + um ajuste local + o bloco manual do roteiro
# antigo + um subdomínio com o mesmo destino (que não é duplicata).
LOCAL='
# ajuste local da VPS: rota extra (precisa sobreviver)
extra.test {
	respond "extra-ok {host}"
}
'
COMMENT='
# AdScale (roteiro antigo): adscaleapp.com -> app:3000
'
BLOCK='adscaleapp.com {
	reverse_proxy app:3000 {
		transport http {
			read_timeout 30m
			write_timeout 30m
		}
	}
}
'
REPORTS='
# relatórios do AdScale: subdomínio com o mesmo destino (precisa sobreviver)
reports.adscaleapp.com {
	reverse_proxy app:3000 {
		transport http {
			read_timeout 30m
			write_timeout 30m
		}
	}
}
'
SSLIP_HOST=adscale.45-81-6-225.sslip.io
SSLIP="$SSLIP_HOST {
	reverse_proxy app:3000 {
		transport http {
			read_timeout 30m
			write_timeout 30m
		}
	}
}
"
{ cat "$WORK/Caddyfile.base"; printf '%s' "$LOCAL" "$COMMENT" "$BLOCK" "$REPORTS"; } > "$WORK/Caddyfile.fixture"
{ cat "$WORK/Caddyfile.base"; printf '%s' "$LOCAL" "$COMMENT" "$REPORTS"; } > "$WORK/Caddyfile.expected"

# ------------------------------------------------------------------ 1. ambiente
section "1. interpretação do Compose: aspas, comentário, export e precedência"
write_env <<EOF
$(base_env)
export ADSCALE_DOMAIN="adscale.test"   # comentário na linha
ADSCALE_UPSTREAM='app:3000'
COMPOSE_FILE="docker-compose.yml:docker-compose.gpu.yml$EXTRA"
EOF
r="$(sh docker/vps/resolve.sh)"; rc=$?
echo "$r"
[ "$rc" = 0 ] && ok "resolve.sh sai com 0" || bad "resolve.sh saiu com $rc"
[ "$(printf '%s\n' "$r" | sed -n 's/^adscale_domain=//p')" = adscale.test ] && ok "domínio entre aspas, com comentário e export: adscale.test" || bad "domínio lido errado"
[ "$(printf '%s\n' "$r" | sed -n 's/^adscale_upstream=//p')" = app:3000 ] && ok "upstream entre aspas simples: app:3000" || bad "upstream lido errado"
case "$(printf '%s\n' "$r" | sed -n 's/^files=//p')" in
  "docker-compose.yml:docker-compose.gpu.yml${EXTRA}:docker-compose.vps.yml") ok "COMPOSE_FILE entre aspas mantém o perfil de GPU e acrescenta o da VPS" ;;
  *) bad "COMPOSE_FILE efetivo inesperado" ;;
esac
[ "$(ADSCALE_DOMAIN=do-shell.test sh docker/vps/resolve.sh | sed -n 's/^adscale_domain=//p')" = do-shell.test ] \
  && ok "o ambiente do shell vale mais que o .env (como no Compose)" || bad "precedência do shell"
sed -i 's|^COMPOSE_FILE=.*|COMPOSE_FILE="docker-compose.yml:docker-compose.vps.yml'"$EXTRA"'"|' .env
[ "$(sh docker/vps/resolve.sh files)" = "docker-compose.yml:docker-compose.vps.yml${EXTRA}" ] \
  && ok "com o perfil já no .env, não duplica" || bad "duplicou o perfil"

# ------------------------------------------------------------------ 2. Tailscale
section "2. combinação com o Tailscale é recusada antes de ativar"
write_env <<EOF
$(base_env)
COMPOSE_FILE=docker-compose.yml:docker-compose.tailscale.yml$EXTRA
EOF
reset_log
sh docker/vps/resolve.sh >/dev/null 2>&1; rc=$?; [ "$rc" = 4 ] && ok "resolve.sh recusa (código 4)" || bad "resolve.sh código $rc"
sh docker/vps/ensure-adscale-network.sh >/dev/null 2>&1; rc=$?; [ "$rc" != 0 ] && ok "ensure-adscale-network.sh recusa" || bad "ensure aceitou"
[ "$(calls 'network create')" = 0 ] && ok "nenhuma rede foi criada" || bad "criou rede"
sh docker/vps/check-config.sh >/dev/null 2>&1; rc=$?; [ "$rc" != 0 ] && ok "check-config.sh recusa" || bad "check aceitou"
sh docker/vps/remove-manual-block.sh --dry-run >/dev/null 2>&1; rc=$?; [ "$rc" != 0 ] && ok "remove-manual-block.sh recusa" || bad "remover aceitou"
doc_chain >/dev/null 2>&1; rc=$?; [ "$rc" != 0 ] && ok "a cadeia do documento para (código $rc)" || bad "a cadeia passou"
show_calls
[ "$(ups)" = 0 ] && ok "nenhum 'compose up' foi chamado" || bad "chamou up"

# ------------------------------------------------------------- 3. o removedor
section "3. removedor: só o domínio exato; o resto do arquivo fica byte a byte igual"
write_env <<EOF
$(base_env)
COMPOSE_FILE=docker-compose.yml$EXTRA
EOF
rm -f Caddyfile.bak-*
cp "$WORK/Caddyfile.fixture" Caddyfile
sh docker/vps/remove-manual-block.sh --dry-run >/dev/null 2>&1
cmp -s Caddyfile "$WORK/Caddyfile.fixture" && [ -z "$(ls Caddyfile.bak-* 2>/dev/null)" ] && ok "--dry-run não altera nada nem cria cópia" || bad "--dry-run alterou"
sh docker/vps/remove-manual-block.sh >"$WORK/rm.out" 2>&1; rc=$?
cat "$WORK/rm.out"
[ "$rc" = 0 ] && ok "remoção com código 0" || bad "remoção com código $rc"
cmp -s Caddyfile "$WORK/Caddyfile.expected" && ok "arquivo = original menos só o bloco da raiz (comparação byte a byte do resto)" || { bad "o arquivo difere do esperado"; diff "$WORK/Caddyfile.expected" Caddyfile | head -20; }
grep -q '^reports.adscaleapp.com {' Caddyfile && grep -q 'extra-ok' Caddyfile && grep -q 'roteiro antigo' Caddyfile && ok "subdomínio, ajuste local e comentário preservados" || bad "perdeu algo"
cmp -s Caddyfile.bak-* "$WORK/Caddyfile.fixture" && ok "a cópia datada é idêntica ao original" || bad "cópia diferente"
rm -f Caddyfile.bak-*
sh docker/vps/remove-manual-block.sh >/dev/null 2>&1; rc=$?
cmp -s Caddyfile "$WORK/Caddyfile.expected" && [ "$rc" = 0 ] && [ -z "$(ls Caddyfile.bak-* 2>/dev/null)" ] && ok "segunda execução: nada a remover, sem cópia nova" || bad "não idempotente"

refuses() { # descrição, código esperado, conteúdo do Caddyfile
  local d="$1" want="$2" content="$3"
  rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*
  printf '%s' "$content" > Caddyfile; cp Caddyfile "$WORK/before"
  sh docker/vps/remove-manual-block.sh >"$WORK/rm.out" 2>&1; local rc=$?
  if [ "$rc" = "$want" ] && cmp -s Caddyfile "$WORK/before" && [ -z "$(ls Caddyfile.bak-* Caddyfile.bloco-removido-* 2>/dev/null)" ]; then
    ok "$d: recusa (código $rc), arquivo intacto, sem cópia"
  else
    bad "$d: código $rc (esperado $want) ou arquivo alterado"; cat "$WORK/rm.out"
  fi
}
nothing() { # descrição, conteúdo
  local d="$1" content="$2"
  rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*
  printf '%s' "$content" > Caddyfile; cp Caddyfile "$WORK/before"
  sh docker/vps/remove-manual-block.sh >"$WORK/rm.out" 2>&1; local rc=$?
  if [ "$rc" = 0 ] && cmp -s Caddyfile "$WORK/before" && [ -z "$(ls Caddyfile.bak-* Caddyfile.bloco-removido-* 2>/dev/null)" ] && grep -q 'nada a remover' "$WORK/rm.out"; then
    ok "$d: nada a remover, arquivo intacto"
  else
    bad "$d: alterou ou código $rc"; cat "$WORK/rm.out"
  fi
}
B="$(cat "$WORK/Caddyfile.base")"$'\n'
nothing "só subdomínio + comentário + outro site no mesmo destino" "$B$LOCAL$COMMENT$REPORTS
outro.test {
	reverse_proxy app:3000
}
"
nothing "curinga e outro domínio" "$B
*.adscaleapp.com {
	reverse_proxy app:3000
}
adscaleapp.com.br {
	reverse_proxy app:3000
}
"
refuses "endereço com mais de um nome" 2 "$B
adscaleapp.com, www.adscaleapp.com {
	reverse_proxy app:3000
}
"
refuses "endereço em duas linhas" 2 "$B
www.adscaleapp.com,
adscaleapp.com {
	reverse_proxy app:3000
}
"
refuses "dois blocos do domínio exato" 4 "$B$BLOCK
https://adscaleapp.com {
	reverse_proxy app:3000
}
"
refuses "bloco do domínio com outra diretiva" 4 "$B
adscaleapp.com {
	header X-Local 1
	reverse_proxy app:3000
}
"
refuses "bloco do domínio com outro destino" 4 "$B
adscaleapp.com {
	reverse_proxy outro:9000
}
"
refuses "bloco do domínio escrito numa linha" 4 "$B
adscaleapp.com { reverse_proxy app:3000 }
"
refuses "chaves que não fecham" 3 "$B$BLOCK
sobra.test {
	respond \"x\"
"

# ---- 3b. os dois nomes do roteiro antigo: legado (sslip), domínio final, ou os dois
section "3b. removedor: bloco legado (sslip), domínio final e os dois, sem confundir os nomes"
write_env <<EOF
$(base_env)
COMPOSE_FILE=docker-compose.yml$EXTRA
EOF
rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*
# (i) só o legado: sai ele, e o resto (inclusive reports e o ajuste local) fica byte a byte
{ cat "$WORK/Caddyfile.base"; printf '%s' "$LOCAL" "$COMMENT" "$SSLIP" "$REPORTS"; } > Caddyfile; cp Caddyfile "$WORK/fx-sslip"
sh docker/vps/remove-manual-block.sh --check >"$WORK/rm.out" 2>&1; rc=$?
[ "$rc" = 10 ] && cmp -s Caddyfile "$WORK/fx-sslip" && [ -z "$(ls Caddyfile.bak-* Caddyfile.bloco-removido-* 2>/dev/null)" ] && ok "3b.1 --check acha o bloco legado (código 10) sem alterar nada" || bad "3b.1 --check: código $rc"
sh docker/vps/remove-manual-block.sh >"$WORK/rm.out" 2>&1; rc=$?
cat "$WORK/rm.out" | head -4
[ "$rc" = 0 ] && cmp -s Caddyfile "$WORK/Caddyfile.expected" && ok "3b.2 só o legado: arquivo = original menos o bloco sslip (resto byte a byte; reports e ajuste local ficam)" || { bad "3b.2 resultado diferente (código $rc)"; diff "$WORK/Caddyfile.expected" Caddyfile | head; }
grep -q '(legado) adscale.45-81-6-225.sslip.io' "$WORK/rm.out" && ! grep -q 'domínio final' "$WORK/rm.out" && ok "3b.3 a saída chama o bloco de legado, não de domínio final" || bad "3b.3 papel errado na saída"
printf '%s' "$SSLIP" > "$WORK/exp-block"
cmp -s Caddyfile.bloco-removido-* "$WORK/exp-block" && cmp -s Caddyfile.bak-* "$WORK/fx-sslip" && ok "3b.4 o texto retirado e a cópia datada foram guardados" || bad "3b.4 bloco guardado/cópia diferentes"
# (ii) os dois ao mesmo tempo
rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*
{ cat "$WORK/Caddyfile.base"; printf '%s' "$LOCAL" "$COMMENT" "$SSLIP" "$BLOCK" "$REPORTS"; } > Caddyfile; cp Caddyfile "$WORK/fx-both"
sh docker/vps/remove-manual-block.sh --dry-run >"$WORK/rm.out" 2>&1; rc=$?
cmp -s Caddyfile "$WORK/fx-both" && [ "$rc" = 0 ] && grep -q 'ATENÇÃO' "$WORK/rm.out" && ok "3b.5 --dry-run com os dois: avisa que há os dois e não grava" || bad "3b.5 dry-run"
sh docker/vps/remove-manual-block.sh >"$WORK/rm.out" 2>&1; rc=$?
cat "$WORK/rm.out" | head -4
[ "$rc" = 0 ] && cmp -s Caddyfile "$WORK/Caddyfile.expected" && ok "3b.6 os dois: ambos saem, o resto do arquivo fica byte a byte" || bad "3b.6 resultado diferente"
grep -q '(legado)' "$WORK/rm.out" && grep -q '(domínio final)' "$WORK/rm.out" && grep -q 'ATENÇÃO' "$WORK/rm.out" && ok "3b.7 a saída nomeia os dois papéis e avisa que havia os dois" || bad "3b.7 saída incompleta"
printf '%s\n%s' "$SSLIP" "$BLOCK" > "$WORK/exp-block"
cmp -s Caddyfile.bloco-removido-* "$WORK/exp-block" && ok "3b.8 o arquivo do bloco retirado tem os dois blocos" || bad "3b.8 bloco guardado diferente"
cp Caddyfile.bloco-removido-* "$WORK/bloco-both"; cp Caddyfile.bak-* "$WORK/bak-both"
# (iii) sem confundir: com ADSCALE_DOMAIN igual ao host sslip, o bloco sslip é o domínio final (e só um)
write_env <<EOF
$(base_env)
ADSCALE_DOMAIN=$SSLIP_HOST
COMPOSE_FILE=docker-compose.yml$EXTRA
EOF
rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*
cp "$WORK/fx-sslip" Caddyfile
sh docker/vps/remove-manual-block.sh >"$WORK/rm.out" 2>&1; rc=$?
[ "$rc" = 0 ] && cmp -s Caddyfile "$WORK/Caddyfile.expected" && grep -q '(domínio final)' "$WORK/rm.out" && ! grep -q '(legado)' "$WORK/rm.out" && ok "3b.9 ADSCALE_DOMAIN = host sslip: um só bloco, como domínio final" || { bad "3b.9"; cat "$WORK/rm.out"; }
write_env <<EOF
$(base_env)
COMPOSE_FILE=docker-compose.yml$EXTRA
EOF
rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*
# (iv) outro ADSCALE_HOST do roteiro: só com --host
MY="$(printf '%s' "$SSLIP" | sed "s/^$SSLIP_HOST/meu.legado.test/")"$'\n' # $(...) tira o \n final
{ cat "$WORK/Caddyfile.base"; printf '%s' "$LOCAL" "$COMMENT" "$MY" "$REPORTS"; } > Caddyfile; cp Caddyfile "$WORK/fx-my"
sh docker/vps/remove-manual-block.sh >"$WORK/rm.out" 2>&1; rc=$?
cmp -s Caddyfile "$WORK/fx-my" && [ "$rc" = 0 ] && grep -q 'nada a remover' "$WORK/rm.out" && ok "3b.10 outro host do roteiro não é removido sem --host" || bad "3b.10"
sh docker/vps/remove-manual-block.sh --host meu.legado.test >"$WORK/rm.out" 2>&1; rc=$?
[ "$rc" = 0 ] && cmp -s Caddyfile "$WORK/Caddyfile.expected" && grep -q '(legado) meu.legado.test' "$WORK/rm.out" && ok "3b.11 --host meu.legado.test retira o bloco como legado" || { bad "3b.11 (código $rc)"; cat "$WORK/rm.out"; diff "$WORK/Caddyfile.expected" Caddyfile | head; }
rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*
# (v) destino app:3000 do roteiro com ADSCALE_UPSTREAM diferente no perfil: continua sendo o bloco
write_env <<EOF
$(base_env)
ADSCALE_UPSTREAM=adscale-app:3000
COMPOSE_FILE=docker-compose.yml$EXTRA
EOF
cp "$WORK/fx-both" Caddyfile
sh docker/vps/remove-manual-block.sh >"$WORK/rm.out" 2>&1; rc=$?
[ "$rc" = 0 ] && cmp -s Caddyfile "$WORK/Caddyfile.expected" && ok "3b.12 upstream app:3000 do roteiro é aceito mesmo com outro destino no perfil" || bad "3b.12"
write_env <<EOF
$(base_env)
COMPOSE_FILE=docker-compose.yml$EXTRA
EOF
rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*
# (vi) esquema, caixa e porta no endereço ainda são o mesmo site
SSLIP_ODD="$(printf '%s' "$SSLIP" | sed 's|^adscale.45-81-6-225.sslip.io|https://ADSCALE.45-81-6-225.SSLIP.IO:443|')"$'\n'
{ cat "$WORK/Caddyfile.base"; printf '%s' "$LOCAL" "$COMMENT" "$SSLIP_ODD" "$REPORTS"; } > Caddyfile
sh docker/vps/remove-manual-block.sh >"$WORK/rm.out" 2>&1; rc=$?
[ "$rc" = 0 ] && cmp -s Caddyfile "$WORK/Caddyfile.expected" && ok "3b.13 https://HOST:443 em maiúsculas é o mesmo site" || { bad "3b.13 (código $rc)"; cat "$WORK/rm.out"; diff "$WORK/Caddyfile.expected" Caddyfile | head; }
rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*
nothing "3b.14 subdomínio do host sslip e comentário com o nome" "$B$LOCAL
# o roteiro antigo usava adscale.45-81-6-225.sslip.io
x.adscale.45-81-6-225.sslip.io {
	reverse_proxy app:3000
}
"
refuses "3b.15 legado com outro destino: nenhum dos dois blocos sai" 4 "$B$LOCAL
adscale.45-81-6-225.sslip.io {
	reverse_proxy outro:9000
}
$BLOCK"
refuses "3b.16 dois blocos do host sslip" 4 "$B$SSLIP
https://adscale.45-81-6-225.sslip.io {
	reverse_proxy app:3000
}
"
refuses "3b.17 host sslip entre vários nomes no endereço" 2 "$B
adscale.45-81-6-225.sslip.io, adscaleapp.com {
	reverse_proxy app:3000
}
"
refuses "3b.18 legado com outra diretiva e o final correto: nenhum sai" 4 "$B$BLOCK
adscale.45-81-6-225.sslip.io {
	encode gzip
	reverse_proxy app:3000
}
"

# ---- 3c. recolocar o bloco retirado (restore-manual-block.sh)
section "3c. restore-manual-block.sh: recoloca só o bloco retirado e preserva ajustes posteriores"
rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*
cp "$WORK/Caddyfile.expected" Caddyfile
LATER='
# ajuste posterior à remoção (precisa sobreviver)
depois.test {
	respond "depois-ok {host}"
}
'
printf '%s' "$LATER" >> Caddyfile
cp Caddyfile "$WORK/before-restore"
sh docker/vps/restore-manual-block.sh >"$WORK/rs.out" 2>&1; rc=$?
[ "$rc" = 1 ] && cmp -s Caddyfile "$WORK/before-restore" && ok "3c.1 sem bloco guardado: recusa (código 1), arquivo intacto" || bad "3c.1 código $rc"
cp "$WORK/bloco-both" "Caddyfile.bloco-removido-20260101T000000Z"
sh docker/vps/restore-manual-block.sh --dry-run >"$WORK/rs.out" 2>&1; rc=$?
cmp -s Caddyfile "$WORK/before-restore" && [ "$rc" = 0 ] && [ -z "$(ls Caddyfile.bak-* 2>/dev/null)" ] && ok "3c.2 --dry-run não grava nada nem cria cópia" || bad "3c.2 dry-run"
sh docker/vps/restore-manual-block.sh >"$WORK/rs.out" 2>&1; rc=$?
cat "$WORK/rs.out" | head -3
{ cat "$WORK/before-restore"; printf '\n'; cat "$WORK/bloco-both"; } > "$WORK/exp-restore"
[ "$rc" = 0 ] && cmp -s Caddyfile "$WORK/exp-restore" && ok "3c.3 recolocou os dois blocos no fim; o resto (inclusive o ajuste posterior) byte a byte" || { bad "3c.3 resultado diferente (código $rc)"; diff "$WORK/exp-restore" Caddyfile | head; }
cmp -s Caddyfile.bak-* "$WORK/before-restore" && ok "3c.4 a cópia datada é o arquivo de antes da recolocação" || bad "3c.4 cópia"
grep -q 'depois-ok' Caddyfile && grep -q '^reports.adscaleapp.com {' Caddyfile && grep -q "^$SSLIP_HOST {" Caddyfile && grep -q '^adscaleapp.com {' Caddyfile && ok "3c.5 ajuste posterior, subdomínio e os dois blocos presentes" || bad "3c.5"
cp Caddyfile "$WORK/after-restore"
sh docker/vps/restore-manual-block.sh >"$WORK/rs.out" 2>&1; rc=$?
[ "$rc" = 4 ] && cmp -s Caddyfile "$WORK/after-restore" && ok "3c.6 segunda recolocação: recusa (código 4), nada duplicado" || bad "3c.6 código $rc"
# só um dos dois já existe: também recusa (não duplica)
{ cat "$WORK/before-restore"; printf '\n'; printf '%s' "$BLOCK"; } > Caddyfile; cp Caddyfile "$WORK/one-there"
sh docker/vps/restore-manual-block.sh >"$WORK/rs.out" 2>&1; rc=$?
[ "$rc" = 4 ] && cmp -s Caddyfile "$WORK/one-there" && ok "3c.7 um dos endereços já existe: recusa (código 4), arquivo intacto" || bad "3c.7 código $rc"
printf '%s\n' "$B" 'sobra.test {' > Caddyfile; cp Caddyfile "$WORK/unbal"
sh docker/vps/restore-manual-block.sh >"$WORK/rs.out" 2>&1; rc=$?
[ "$rc" = 3 ] && cmp -s Caddyfile "$WORK/unbal" && ok "3c.8 chaves que não fecham: recusa (código 3), arquivo intacto" || bad "3c.8 código $rc"
rm -f Caddyfile.bak-* Caddyfile.bloco-removido-*

# ------------------------------------------------- 4. falhas param antes do up
section "4. falhas interrompem a cadeia colada do documento antes do 'up'"
write_env <<EOF
$(base_env)
COMPOSE_FILE=docker-compose.yml:docker-compose.smoke.yml$EXTRA
EOF
# 4a bloco manual presente: o Caddy recusa o site duplicado.
cp "$WORK/Caddyfile.fixture" Caddyfile; rm -f Caddyfile.bak-*
reset_log
doc_chain >"$WORK/chain.out" 2>&1; rc=$?
grep -E 'ambiguous|DICA|ERRO' "$WORK/chain.out" | head -4
[ "$rc" != 0 ] && ok "4a. bloco manual presente: a cadeia falha (código $rc)" || bad "4a. a cadeia passou"
show_calls
[ "$(ups)" = 0 ] && ok "4a. nenhum 'compose up' foi chamado" || bad "4a. chamou up"
[ "$("$REAL_DOCKER" ps -aq --filter "label=com.docker.compose.project=$PROJECT" | wc -l)" = 0 ] && ok "4a. nenhum contêiner do projeto foi criado" || bad "4a. criou contêiner"

# 4b falha ao criar a rede (simulada).
"$REAL_DOCKER" network rm adscale_default >/dev/null 2>&1
cp "$WORK/Caddyfile.expected" Caddyfile
reset_log
FAKE_FAIL_NETWORK=1 doc_chain >"$WORK/chain.out" 2>&1; rc=$?
[ "$rc" != 0 ] && ok "4b. falha ao criar a rede: a cadeia falha (código $rc)" || bad "4b. a cadeia passou"
show_calls
[ "$(ups)" = 0 ] && [ "$(calls '^docker compose( .*)? run( |$)')" = 0 ] && ok "4b. nem 'run' nem 'up' foram chamados" || bad "4b. chamou run/up"

# 4c certificado local referenciado e ausente em OUTRO site.
{ cat "$WORK/Caddyfile.expected"; printf '\n%s\n' 'tls-site.test {
	tls /certs/a.pem /certs/a.key
	respond "tls-site"
}'; } > Caddyfile
sh docker/vps/ensure-adscale-network.sh >/dev/null 2>&1
reset_log
doc_chain >"$WORK/chain.out" 2>&1; rc=$?
grep -E 'certs|DICA' "$WORK/chain.out" | head -3 | cut -c1-200
[ "$rc" != 0 ] && ok "4c. certificado ausente: a cadeia falha (código $rc)" || bad "4c. a cadeia passou com certificado ausente"
show_calls
[ "$(ups)" = 0 ] && ok "4c. nenhum 'compose up' foi chamado" || bad "4c. chamou up"
# 4c' o mesmo Caddyfile passa quando OUTRO arquivo do COMPOSE_FILE monta o certificado.
write_env <<EOF
$(base_env)
COMPOSE_FILE=docker-compose.yml:docker-compose.smoke.yml:docker-compose.certs.yml$EXTRA
EOF
FAKE_UP=1 doc_chain >"$WORK/chain.out" 2>&1; rc=$?
[ "$rc" = 0 ] && ok "4c'. com o certificado montado por outro arquivo do COMPOSE_FILE: passa (mesmas montagens)" || { bad "4c'. falhou"; tail -5 "$WORK/chain.out"; }

# ------------------------------------------- 5. rota de cada produto, 3º site
section "5. destino e timeouts por rota; um terceiro site válido passa"
write_env <<EOF
$(base_env)
COMPOSE_FILE=docker-compose.yml:docker-compose.smoke.yml$EXTRA
EOF
{ cat "$WORK/Caddyfile.expected"; printf '\n%s\n' 'terceiro.test {
	reverse_proxy outro:9000
}'; } > Caddyfile
out="$(sh docker/vps/check-config.sh 2>&1)"; rc=$?
echo "$out" | tail -4
[ "$rc" = 0 ] && ok "5a. terceiro site válido (reports + extra + terceiro, sem timeouts) passa" || bad "5a. recusou o terceiro site"
# 5a'. sobra só o bloco legado (sslip): não duplica nada, a validação passa e o AVISO diz o que sobrou
{ cat "$WORK/Caddyfile.expected"; printf '\n%s' "$SSLIP"; } > Caddyfile
out="$(sh docker/vps/check-config.sh 2>&1)"; rc=$?
echo "$out" | grep -A3 AVISO | head -4
[ "$rc" = 0 ] && echo "$out" | grep -q 'AVISO' && echo "$out" | grep -q "legado) $SSLIP_HOST" && ok "5a'. bloco legado remanescente: validação passa e o AVISO o nomeia como legado" || bad "5a'. sem aviso do legado (código $rc)"
cp "$WORK/Caddyfile.expected" Caddyfile
out="$(sh docker/vps/check-config.sh 2>&1)"; rc=$?
[ "$rc" = 0 ] && ! echo "$out" | grep -q 'AVISO' && ok "5a''. sem bloco do roteiro antigo: nenhum aviso" || bad "5a''. aviso indevido ou falha ($rc)"
# AdScale sem timeouts, mas com um terceiro site que tem 2 (a contagem global daria 4).
cp "$WORK/Caddyfile.base" Caddyfile
cp "$ROOT/docker/vps/Caddyfile" "$WORK/vps-Caddyfile.orig"
# Caddyfile da VPS sem os timeouts do site do AdScale.
awk '/^\treverse_proxy \{\$ADSCALE_UPSTREAM\} \{$/ {print "\treverse_proxy {$ADSCALE_UPSTREAM}"; skip=1; next}
     skip { if ($0 ~ /^\t\}$/) skip=0; next } {print}' "$ROOT/docker/vps/Caddyfile" > docker/vps/Caddyfile
grep -q 'read_timeout' docker/vps/Caddyfile && bad "5b. preparo: ainda há timeouts no Caddyfile da VPS"
printf '\n%s\n' 'terceiro.test {
	reverse_proxy outro:9000 {
		transport http {
			read_timeout 30m
			write_timeout 30m
		}
	}
}' >> Caddyfile
out="$(sh docker/vps/check-config.sh 2>&1)"; rc=$?
echo "$out" | grep ERRO | head -3
[ "$rc" != 0 ] && echo "$out" | grep -q 'AdScale: a rota de adscale' && ok "5b. AdScale sem timeouts falha, mesmo com 4 timeouts no arquivo" || bad "5b. aceitou AdScale sem timeouts"
cp "$ROOT/docker/vps/Caddyfile" docker/vps/Caddyfile
# destino do AdScale diferente do esperado (o Caddyfile da VPS aponta para outro lugar)
sed 's|{\$ADSCALE_UPSTREAM}|outro:1|' "$ROOT/docker/vps/Caddyfile" > docker/vps/Caddyfile
out="$(sh docker/vps/check-config.sh 2>&1)"; rc=$?
echo "$out" | grep ERRO | head -2
[ "$rc" != 0 ] && echo "$out" | grep -q 'outro:1' && ok "5c. destino divergente é recusado" || bad "5c. aceitou destino divergente"
cp "$ROOT/docker/vps/Caddyfile" docker/vps/Caddyfile
cp "$WORK/Caddyfile.base" Caddyfile

# -------------------------------------------------------------- 6. caminho feliz
section "6. a partir do perfil desativado: cadeia do documento, depois .env, confirmação e roteamento"
"$REAL_DOCKER" network rm adscale_default >/dev/null 2>&1
{ cat "$WORK/Caddyfile.fixture"; } > Caddyfile
sh docker/vps/remove-manual-block.sh >/dev/null 2>&1
write_env <<EOF
$(base_env)
ADSCALE_DOMAIN="adscaleapp.com"
ADSCALE_UPSTREAM='app:3000'
COMPOSE_FILE="docker-compose.yml:docker-compose.smoke.yml$EXTRA"
EOF
sed -i 's|^DECUPA_TLS_MODE=.*|DECUPA_TLS_MODE=internal|' .env
# a validação sozinha (antes de qualquer up) não pode escrever no armazenamento do Caddy
"$REAL_DOCKER" volume create "${PROJECT}_caddy-data" >/dev/null
sh docker/vps/ensure-adscale-network.sh >/dev/null 2>&1
before="$(volume_entries)"
sh docker/vps/check-config.sh >"$WORK/check6.out" 2>&1; rc=$?
after="$(volume_entries)"
[ "$rc" = 0 ] && ok "6.0 check-config.sh sozinho, com o perfil ainda fora do .env: OK" || { bad "6.0 check-config falhou"; tail -5 "$WORK/check6.out"; }
[ "$before" = "$after" ] && ok "6e. a validação não escreveu no armazenamento do Caddy ($before -> $after entradas)" || bad "6e. o armazenamento mudou ($before -> $after)"
"$REAL_DOCKER" network rm adscale_default >/dev/null 2>&1
reset_log
doc_chain >"$WORK/chain.out" 2>&1; rc=$?
tail -6 "$WORK/chain.out"
[ "$rc" = 0 ] && ok "6a. cadeia do documento: código 0 (perfil desativado no .env)" || bad "6a. cadeia falhou ($rc)"
show_calls
[ "$(ups)" = 1 ] && ok "6b. houve um só 'compose up', depois da validação" || bad "6b. up: $(ups)"
last_run="$(grep -n ' run ' "$DOCKER_LOG" | head -1 | cut -d: -f1)"; up_line="$(grep -nE '^docker compose( .*)? up( |$)' "$DOCKER_LOG" | head -1 | cut -d: -f1)"
[ -n "$last_run" ] && [ -n "$up_line" ] && [ "$last_run" -lt "$up_line" ] && ok "6c. a validação (run) vem antes do up no registro" || bad "6c. ordem inesperada"
grep -A1 -E '^docker compose( .*)? up( |$)' "$DOCKER_LOG" | grep -q 'docker-compose.vps.yml' && ok "6d. o up usou COMPOSE_FILE com o perfil da VPS (tirado do .env + vps)" || bad "6d. o up não tinha o perfil"
dangling="$("$REAL_DOCKER" volume ls -q --filter dangling=true | grep -E '^[0-9a-f]{64}$' | tr '\n' ' ')"
[ -z "$dangling" ] && ok "6f. nenhum volume anônimo ficou para trás" || bad "6f. sobrou volume sem uso: $dangling"
# persistir o perfil no .env (passo 3 do documento) e confirmar (passo 4)
sed -i "s|^COMPOSE_FILE=.*|COMPOSE_FILE=\"$(sh docker/vps/resolve.sh files)\"|" .env
n="$(docker compose config | grep -c adscale_default)"
[ "$n" -gt 0 ] && ok "6g. com o .env atualizado, o 'docker compose config' mostra adscale_default ($n)" || bad "6g. sem adscale_default"
"$REAL_DOCKER" compose -p "$ADSCALE_PROJECT" -f "$WORK/adscale/compose.yml" up -d >/dev/null 2>&1
sleep 4
a=""; d=""
for i in 1 2 3 4 5 6 7 8; do
  a="$(get_host adscaleapp.com "$HTTPS_PORT")"; d="$(get_host decupa.test "$HTTPS_PORT")"
  [ -n "$a" ] && [ -n "$d" ] && break; sleep 2
done
case "$a" in ADSCALE*adscaleapp.com*) ok "6h. adscaleapp.com (domínio e destino entre aspas no .env) -> AdScale: $a" ;; *) bad "6h. AdScale não respondeu: '$a'" ;; esac
case "$d" in DECUPA*decupa.test*) ok "6i. decupa.test continua no Decupa: $d" ;; *) bad "6i. Decupa não respondeu: '$d'" ;; esac

# Mesmo bloco local usado após a migração; o Compose recria só o Caddy.
cat >> Caddyfile <<'EOF'
bacofolio.test {
    tls internal
    reverse_proxy winefolio-web:3000
}
EOF
wine_container="$("$REAL_DOCKER" run -d --network "$WINE_NET_ID" --network-alias winefolio-web \
  ${VPS_SMOKE_PIDS_LIMIT:+--pids-limit "$VPS_SMOKE_PIDS_LIMIT"} node:22-alpine \
  node -e "require('http').createServer((q,r)=>r.end('WINEFOLIO')).listen(3000)")" || exit 1
old_caddy="$(docker compose ps -q caddy)"
docker compose up -d --no-deps --force-recreate caddy || exit 1
new_caddy="$(docker compose ps -q caddy)"
[ -n "$new_caddy" ] && [ "$old_caddy" != "$new_caddy" ] || exit 1
for attempt in {1..15}; do
  w="$(get_host bacofolio.test "$HTTPS_PORT")"
  a="$(get_host adscaleapp.com "$HTTPS_PORT")"
  d="$(get_host decupa.test "$HTTPS_PORT")"
  if [[ "$w" == WINEFOLIO && "$a" == ADSCALE*adscaleapp.com* && "$d" == DECUPA*decupa.test* ]]; then break; fi
  sleep 1
done
[[ "$w" == WINEFOLIO && "$a" == ADSCALE*adscaleapp.com* && "$d" == DECUPA*decupa.test* ]] \
  && ok "6j. Caddy recriado encaminhou os três hosts aos destinos corretos" || bad "6j. respostas: $d / $a / $w"

# --------------------------------------------------------------- 7. GPU e CPU
section "7. o perfil preserva a configuração de GPU (e a de CPU)"
for variant in cpu gpu; do
  case "$variant" in
    gpu) cf="docker-compose.yml:docker-compose.gpu.yml$EXTRA" ;;
    cpu) cf="docker-compose.yml$EXTRA" ;;
  esac
  write_env <<EOF
$(base_env)
DECUPA_IMAGE=decupa-smoke
ADSCALE_DOMAIN=adscaleapp.com
COMPOSE_FILE="$cf"
EOF
  cp "$WORK/Caddyfile.expected" Caddyfile
  reset_log
  FAKE_UP=1 doc_chain >"$WORK/chain.out" 2>&1; rc=$?
  [ "$rc" = 0 ] && ok "7 $variant: a cadeia do documento passa" || { bad "7 $variant: cadeia falhou"; tail -4 "$WORK/chain.out"; }
  used="$(grep -A1 -E '^docker compose( .*)? up( |$)' "$DOCKER_LOG" | sed -n 's/.*\[COMPOSE_FILE=\(.*\)\]/\1/p')"
  cfg="$(COMPOSE_FILE="$used" docker compose config 2>/dev/null)"
  if [ "$variant" = gpu ]; then
    printf '%s' "$used" | grep -q 'docker-compose.gpu.yml' && ok "7 gpu: o up recebeu o arquivo de GPU: $used" || bad "7 gpu: o up perdeu a GPU ($used)"
    printf '%s\n' "$cfg" | grep -q 'image: decupa-smoke:cuda' && printf '%s\n' "$cfg" | grep -q 'driver: nvidia' && ok "7 gpu: configuração efetiva com variante cuda e reserva de GPU" || bad "7 gpu: configuração sem cuda/GPU"
  else
    printf '%s\n' "$cfg" | grep -q 'image: decupa-smoke:cpu' && ! printf '%s\n' "$cfg" | grep -q 'driver: nvidia' && ok "7 cpu: configuração efetiva com variante cpu e sem GPU" || bad "7 cpu: configuração inesperada"
  fi
  printf '%s\n' "$cfg" | grep -q 'name: adscale_default' && ok "7 $variant: o Caddy está também em adscale_default" || bad "7 $variant: sem adscale_default"
done

# ------------------------------------------- 8. ativação que falha: voltar
section "8. ativação que falha depois de o disco mudar: voltar pelos passos do documento"
LC_BASE="$WORK/Caddyfile.base.lc"
sed 's|^\t{\$DECUPA_CADDY_GLOBAL}$|&\n\tlocal_certs|' "$WORK/Caddyfile.base" > "$LC_BASE"
grep -q '^	local_certs$' "$LC_BASE" || bad "8.preparo: local_certs não entrou no Caddyfile base"
compose_edit_on() { # o ajuste manual do roteiro antigo: o Caddy também em adscale_default
  awk '
    /^    entrypoint: \["\/bin\/sh", "\/usr\/local\/bin\/decupa-caddy-entrypoint.sh"\]$/ { print; print "    networks:"; print "      - default"; print "      - adscale_default"; next }
    /^volumes:$/ && !done { print "networks:"; print "  adscale_default:"; print "    external: true"; print ""; done = 1 }
    { print }
  ' "$ROOT/docker-compose.yml" > "$INST/docker-compose.yml"
}
compose_edit_off() { cp "$ROOT/docker-compose.yml" "$INST/docker-compose.yml"; } # o operador desfaz à mão
cid() { "$REAL_DOCKER" ps -q --filter "label=com.docker.compose.project=$1" --filter "label=com.docker.compose.service=$2"; }
net_id() { "$REAL_DOCKER" network inspect adscale_default --format '{{.Id}}' 2>/dev/null; }
caddy_running() { [ "$("$REAL_DOCKER" ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=caddy" --filter status=running | wc -l | tr -d ' ')" = 1 ]; }
hosts_ok() { # host... -> 0 se todos respondem pelo destino certo
  local h b
  for h in "$@"; do
    b="$(get_host "$h" "$HTTPS_PORT")"
    case "$h:$b" in decupa.test:DECUPA*|*:ADSCALE*) ;; *) return 1 ;; esac
  done
}
wait_hosts() { local i; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do hosts_ok "$@" && return 0; sleep 2; done; return 1; }
LATER_COMPOSE='# ajuste posterior no compose'
pre_state() { # sslip | both: instalação como o roteiro antigo a deixava, no ar de verdade
  local b="$SSLIP"
  [ "$1" = both ] && b="$SSLIP$BLOCK"
  rm -f Caddyfile.bak-* Caddyfile.bloco-removido-* docker-compose.yml.pre-adscale docker-compose.yml.desfazer.patch
  cp "$ROOT/docker-compose.vps.yml" docker-compose.vps.yml
  cp "$ROOT/docker/vps/Caddyfile" docker/vps/Caddyfile
  write_env <<EOF2
$(base_env)
COMPOSE_FILE=docker-compose.yml:docker-compose.smoke.yml$EXTRA
EOF2
  { cat "$LC_BASE"; printf '%s' "$LOCAL" "$COMMENT" "$b" "$REPORTS"; } > Caddyfile
  compose_edit_on
  cp Caddyfile "$WORK/caddy.pre"; cp docker-compose.yml "$WORK/compose.pre"
  "$REAL_DOCKER" compose -p "$ADSCALE_PROJECT" -f "$WORK/adscale/compose.yml" up -d >/dev/null 2>&1
  sh docker/vps/ensure-adscale-network.sh >/dev/null 2>&1
  docker compose up -d --force-recreate caddy >"$WORK/pre-up.out" 2>&1 || tail -5 "$WORK/pre-up.out"
}
IFS= read -r -d '' B_PATCH <<'EOF2' || true
patch --dry-run -R docker-compose.yml < docker-compose.yml.desfazer.patch \
  && patch --no-backup-if-mismatch -R docker-compose.yml < docker-compose.yml.desfazer.patch
EOF2
IFS= read -r -d '' D_CHAIN <<'EOF2' || true
sh docker/vps/revert-compose-file.sh \
  && sh docker/vps/check-config.sh --atual \
  && docker compose up -d --force-recreate caddy
EOF2
A_RESTORE=$'sh docker/vps/restore-manual-block.sh --dry-run\nsh docker/vps/restore-manual-block.sh'
B_PATCH="${B_PATCH%$'\n'}"; D_CHAIN="${D_CHAIN%$'\n'}"

migrate_step1() { # passo 1 do documento + ajustes posteriores; $1 = sufixo do rótulo, $2 = sslip | both, $3 = prefixo (padrão 8$1)
  local P="${3:-8$1}"
  doc_run 'sh docker/vps/remove-manual-block.sh --dry-run' >"$WORK/s1.out" 2>&1; local rc=$?
  cmp -s Caddyfile "$WORK/caddy.pre" && [ "$rc" = 0 ] && ok "$P.1 passo 1: --dry-run não grava nada" || bad "$P.1 dry-run ($rc)"
  [ "${2:-}" != both ] || { grep -q 'ATENÇÃO' "$WORK/s1.out" && ok "$P.1b o dry-run avisa que há os dois blocos" || bad "$P.1b sem aviso dos dois"; }
  doc_run 'cp -p docker-compose.yml docker-compose.yml.pre-adscale' >/dev/null 2>&1
  doc_run 'sh docker/vps/remove-manual-block.sh' >"$WORK/s1.out" 2>&1; rc=$?
  head -3 "$WORK/s1.out"
  [ "$rc" = 0 ] && ! grep -q "sslip.io {" Caddyfile && grep -q 'extra-ok' Caddyfile && grep -q '^reports.adscaleapp.com {' Caddyfile && ok "$P.2 passo 1: bloco(s) retirado(s); ajuste local e reports ficam" || bad "$P.2 remoção ($rc)"
  compose_edit_off
  doc_run 'diff -u docker-compose.yml.pre-adscale docker-compose.yml > docker-compose.yml.desfazer.patch || true' >/dev/null 2>&1
  [ -s docker-compose.yml.desfazer.patch ] && ok "$P.3 a diferença do compose ficou guardada para a volta" || bad "$P.3 patch vazio"
  # ajustes feitos DEPOIS da remoção: precisam sobreviver à volta
  printf '%s' "$LATER" >> Caddyfile
  echo "$LATER_COMPOSE" >> docker-compose.yml
  cp Caddyfile "$WORK/caddy.later"; cp docker-compose.yml "$WORK/compose.later"
}
check_rollback_files() { # $1 = rótulo, $2 = arquivo com o(s) bloco(s) que deveria(m) voltar
  { cat "$WORK/caddy.later"; printf '\n'; cat "$2"; } > "$WORK/exp-caddy"
  cmp -s Caddyfile "$WORK/exp-caddy" && ok "$1 Caddyfile: voltou o bloco; ajuste posterior e resto byte a byte" || { bad "$1 Caddyfile difere"; diff "$WORK/exp-caddy" Caddyfile | head; }
  { cat "$WORK/compose.pre"; echo "$LATER_COMPOSE"; } > "$WORK/exp-compose"
  cmp -s docker-compose.yml "$WORK/exp-compose" && ok "$1 docker-compose.yml: ajuste manual de volta; ajuste posterior preservado" || { bad "$1 compose difere"; diff "$WORK/exp-compose" docker-compose.yml | head; }
}

# ---- 8A: falha ANTES do up (config nova inválida); o proxy no ar não foi tocado
echo "(8A) instalação com o bloco legado (sslip) e o compose editado; a validação da config nova falha"
pre_state sslip
caddy0="$(cid "$PROJECT" caddy)"; decupa0="$(cid "$PROJECT" decupa)"; app0="$(cid "$ADSCALE_PROJECT" app)"; net0="$(net_id)"
wait_hosts decupa.test "$SSLIP_HOST" && ok "8A.0 estado anterior no ar de verdade: decupa.test e $SSLIP_HOST respondem" || bad "8A.0 o estado anterior não subiu"
migrate_step1 A sslip
sed -i 's|^\treverse_proxy {\$ADSCALE_UPSTREAM} {$|\tnao_existe_diretiva 1\n&|' docker/vps/Caddyfile
grep -q nao_existe_diretiva docker/vps/Caddyfile || bad "8A.preparo: a falha não foi injetada"
reset_log
doc_chain >"$WORK/chain.out" 2>&1; rc=$?
grep -E 'ERRO|nao_existe' "$WORK/chain.out" | head -3 | cut -c1-200
[ "$rc" != 0 ] && ok "8A.4 passo 2: a cadeia falha na validação (código $rc)" || bad "8A.4 a cadeia passou"
show_calls
[ "$(ups)" = 0 ] && ok "8A.5 nenhum 'compose up': falha ANTES do up" || bad "8A.5 chamou up"
doc_run 'docker compose ps caddy' 2>&1 | cut -c1-150 | tail -2
[ "$(cid "$PROJECT" caddy)" = "$caddy0" ] && caddy_running && ok "8A.6 o mesmo contêiner do Caddy segue no ar (nada foi recriado)" || bad "8A.6 o Caddy mudou"
hosts_ok decupa.test "$SSLIP_HOST" && ok "8A.7 o proxy segue com a config antiga: o host sslip ainda responde, embora o bloco já tenha saído do disco" || bad "8A.7 o proxy parou de responder"
cp "$ROOT/docker/vps/Caddyfile" docker/vps/Caddyfile
doc_run "$A_RESTORE" >"$WORK/s2.out" 2>&1; rc=$?
[ "$rc" = 0 ] && ok "8A.8 volta A (Caddyfile): bloco recolocado" || { bad "8A.8 restore ($rc)"; cat "$WORK/s2.out"; }
doc_run "$B_PATCH" >"$WORK/s2.out" 2>&1; rc=$?
[ "$rc" = 0 ] && ok "8A.9 volta B (compose): ajuste manual reaplicado ao contrário" || { bad "8A.9 patch ($rc)"; cat "$WORK/s2.out"; }
check_rollback_files "8A.10" "Caddyfile.bloco-removido-"*
doc_run 'sh docker/vps/check-config.sh --atual' >"$WORK/s2.out" 2>&1; rc=$?
tail -3 "$WORK/s2.out"
[ "$rc" = 0 ] && ok "8A.11 volta D: --atual valida a configuração anterior no Caddy (sem perfil da VPS)" || bad "8A.11 --atual ($rc)"
[ "$(ups)" = 0 ] && [ "$(cid "$PROJECT" caddy)" = "$caddy0" ] && ok "8A.12 nada precisou ser recriado" || bad "8A.12 recriou"
"$REAL_DOCKER" restart "$caddy0" >/dev/null 2>&1
wait_hosts decupa.test "$SSLIP_HOST" && ok "8A.13 reiniciar o proxy agora o mantém igual ao que estava no ar (disco = no ar)" || bad "8A.13 reinício quebrou"
[ "$(net_id)" = "$net0" ] && [ "$(cid "$PROJECT" decupa)" = "$decupa0" ] && [ "$(cid "$ADSCALE_PROJECT" app)" = "$app0" ] && ok "8A.14 a rede adscale_default, o Decupa e o AdScale não foram tocados" || bad "8A.14 algo foi recriado"

# ---- 8B: o up FALHA depois de o contêiner antigo ser substituído (porta ocupada)
echo "(8B) instalação com os dois blocos; a validação passa e o up falha: o proxy cai"
pre_state both
caddy0="$(cid "$PROJECT" caddy)"; decupa0="$(cid "$PROJECT" decupa)"; app0="$(cid "$ADSCALE_PROJECT" app)"; net0="$(net_id)"
wait_hosts decupa.test "$SSLIP_HOST" adscaleapp.com && ok "8B.0 estado anterior no ar: decupa.test, $SSLIP_HOST e adscaleapp.com respondem" || bad "8B.0 o estado anterior não subiu"
migrate_step1 B both
BUSY="$(free_port)"
"$REAL_DOCKER" run -d --name vpssmoke-busy ${VPS_SMOKE_PIDS_LIMIT:+--pids-limit "$VPS_SMOKE_PIDS_LIMIT"} -p "$BUSY:8080" node:22-alpine \
  node -e "require('http').createServer((q,r)=>r.end('busy')).listen(8080)" >/dev/null 2>&1
awk -v busy="$BUSY" '{print} /^  caddy:$/ && !d { print "    ports:"; print "      - \"" busy ":8080\""; d = 1 }' "$ROOT/docker-compose.vps.yml" > docker-compose.vps.yml
reset_log
doc_chain >"$WORK/chain.out" 2>&1; rc=$?
grep -iE 'ERRO|address|bind|already|Error' "$WORK/chain.out" | head -3 | cut -c1-200
[ "$rc" != 0 ] && ok "8B.4 passo 2: a cadeia falha no up (código $rc)" || bad "8B.4 a cadeia passou"
show_calls
[ "$(ups)" = 1 ] && [ "$(calls '^docker compose( .*)? run( |$)')" -ge 1 ] && ok "8B.5 a validação passou (run) e o up falhou: falha NO up, não antes" || bad "8B.5 ordem inesperada (up=$(ups))"
doc_run 'docker compose ps caddy' 2>&1 | cut -c1-150 | tail -2
caddy_running && bad "8B.6 o Caddy está no ar" || ok "8B.6 o proxy está parado ou ausente: o contêiner antigo já tinha sido substituído"
hosts_ok decupa.test && bad "8B.7 decupa.test ainda responde" || ok "8B.7 decupa.test não responde: o Decupa ficou fora do ar pelo proxy"
cp "$ROOT/docker-compose.vps.yml" docker-compose.vps.yml
"$REAL_DOCKER" rm -f vpssmoke-busy >/dev/null 2>&1
doc_run "$A_RESTORE" >"$WORK/s2.out" 2>&1; rc=$?
[ "$rc" = 0 ] && ok "8B.8 volta A (Caddyfile): os dois blocos recolocados" || { bad "8B.8 restore ($rc)"; cat "$WORK/s2.out"; }
doc_run "$B_PATCH" >"$WORK/s2.out" 2>&1; rc=$?
[ "$rc" = 0 ] && ok "8B.9 volta B (compose): ajuste manual reaplicado ao contrário" || { bad "8B.9 patch ($rc)"; cat "$WORK/s2.out"; }
check_rollback_files "8B.10" "Caddyfile.bloco-removido-"*
reset_log
doc_run "$D_CHAIN" >"$WORK/s2.out" 2>&1; rc=$?
tail -4 "$WORK/s2.out" | cut -c1-160
[ "$rc" = 0 ] && ok "8B.11 volta D: --atual valida e o proxy é recriado com a configuração anterior" || bad "8B.11 ($rc)"
show_calls
last_run="$(grep -n ' run ' "$DOCKER_LOG" | head -1 | cut -d: -f1)"; up_line="$(grep -nE '^docker compose( .*)? up( |$)' "$DOCKER_LOG" | head -1 | cut -d: -f1)"
[ -n "$last_run" ] && [ -n "$up_line" ] && [ "$last_run" -lt "$up_line" ] && ok "8B.12 a validação veio antes da recriação no registro" || bad "8B.12 ordem"
grep -A1 -E '^docker compose( .*)? up( |$)' "$DOCKER_LOG" | grep -q 'docker-compose.vps.yml' && bad "8B.13 o up da volta usou o perfil da VPS" || ok "8B.13 o up da volta usou a configuração anterior (sem o perfil da VPS)"
wait_hosts decupa.test "$SSLIP_HOST" adscaleapp.com && ok "8B.14 depois da volta, decupa.test, $SSLIP_HOST e adscaleapp.com respondem de novo" || bad "8B.14 o proxy não voltou"
[ "$(net_id)" = "$net0" ] && [ "$(cid "$PROJECT" decupa)" = "$decupa0" ] && [ "$(cid "$ADSCALE_PROJECT" app)" = "$app0" ] && ok "8B.15 rede em uso, Decupa e AdScale não foram recriados" || bad "8B.15 algo foi recriado"
grep -q 'network rm' "$ROOT/docs/implantacao-docker.md" && bad "8B.16 o documento manda remover rede" || ok "8B.16 o documento não manda remover a rede adscale_default"

# ------------------------- 9. passo C: .env já gravado e late.yml com a rede de outro site
section "9. passo C da volta: .env já gravado e um late.yml que liga o Caddy à rede de outro site"
STEP3=$'grep -E \'^(export +)?COMPOSE_FILE=\' .env > compose-file.pre-adscale || true\nsh docker/vps/resolve.sh files'
C_DOC=$'sh docker/vps/revert-compose-file.sh --dry-run\nsh docker/vps/revert-compose-file.sh'
caddy_nets() { # COMPOSE_FILE -> redes do serviço caddy na composição efetiva
  (cd "$INST" && COMPOSE_FILE="$1" "$REAL_DOCKER" compose config 2>/dev/null) | awk '
    /^[a-z]/ { s = 0; n = 0 }
    /^  caddy:$/ { s = 1; next }
    s && /^  [A-Za-z]/ { s = 0 }
    s && /^    networks:$/ { n = 1; next }
    n && /^      [A-Za-z0-9_.-]+:/ { x = $1; sub(/:$/, "", x); print x; next }
    n && !/^      / { n = 0 }'
}
ctr_nets() { "$REAL_DOCKER" inspect "$1" --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' 2>/dev/null; }
has_word() { case " $1 " in *" $2 "*) return 0 ;; *) return 1 ;; esac; }
cat > "$INST/late.yml" <<'EOF2'
services:
  caddy:
    networks:
      - default
      - outro_default
networks:
  outro_default:
    external: true
EOF2
"$REAL_DOCKER" network create outro_default >/dev/null 2>&1
"$REAL_DOCKER" run -d --name vpssmoke-other --network outro_default ${VPS_SMOKE_PIDS_LIMIT:+--pids-limit "$VPS_SMOKE_PIDS_LIMIT"} node:22-alpine \
  node -e "require('http').createServer((q,r)=>r.end('OUTRO')).listen(8080)" >/dev/null 2>&1
other0="$("$REAL_DOCKER" ps -q --filter name=vpssmoke-other)"
onet0="$("$REAL_DOCKER" network inspect outro_default --format '{{.Id}}')"

echo "(9A) migração real; passo 3 gravado; depois um late.yml; a recriação falha; volta pelo documento"
pre_state sslip
migrate_step1 C sslip 9
decupa0="$(cid "$PROJECT" decupa)"; app0="$(cid "$ADSCALE_PROJECT" app)"; net0="$(net_id)"
reset_log
doc_chain >"$WORK/chain.out" 2>&1; rc=$?
[ "$rc" = 0 ] && ok "9A.4 passo 2: a cadeia valida e recria (caminho normal da migração)" || { bad "9A.4 cadeia ($rc)"; tail -5 "$WORK/chain.out"; }
doc_run "$STEP3" >"$WORK/s3.out" 2>&1; rc=$?
[ "$rc" = 0 ] && [ -f "$INST/compose-file.pre-adscale" ] && ok "9A.5 passo 3: o registro da linha anterior foi guardado" || bad "9A.5 registro ($rc)"
OLD_LINE="$(cat "$INST/compose-file.pre-adscale")"
WRITTEN="$(cd "$INST" && sh docker/vps/resolve.sh files)"
sed -i "s|^COMPOSE_FILE=.*|COMPOSE_FILE=$WRITTEN|" "$INST/.env"
[ "$(cd "$INST" && sh docker/vps/resolve.sh atual)" = "$WRITTEN" ] && ok "9A.6 o .env agora grava o perfil: $WRITTEN" || bad "9A.6 .env não ficou como o passo 3 manda"
# depois da ativação, um arquivo posto à mão: o Caddy entra na rede de outro site
sed -i "s|^COMPOSE_FILE=.*|&:late.yml|" "$INST/.env"
(cd "$INST" && docker compose up -d --force-recreate caddy) >"$WORK/late-up.out" 2>&1; rc=$?
caddy1="$(cid "$PROJECT" caddy)"
[ "$rc" = 0 ] && has_word "$(ctr_nets "$caddy1")" outro_default && has_word "$(ctr_nets "$caddy1")" adscale_default && ok "9A.7 com o late.yml, o Caddy está em outro_default e adscale_default" || { bad "9A.7 late.yml ($rc: $(ctr_nets "$caddy1"))"; tail -3 "$WORK/late-up.out"; }
wait_hosts decupa.test adscaleapp.com && ok "9A.8 decupa.test e adscaleapp.com respondem com perfil + late.yml" || bad "9A.8 hosts"
CUR_LINE="$(grep '^COMPOSE_FILE=' "$INST/.env")"
cp "$INST/.env" "$WORK/env.before-C"
# falha: a recriação seguinte esbarra numa porta ocupada (como em 8B)
BUSY="$(free_port)"
"$REAL_DOCKER" rm -f vpssmoke-busy >/dev/null 2>&1
"$REAL_DOCKER" run -d --name vpssmoke-busy ${VPS_SMOKE_PIDS_LIMIT:+--pids-limit "$VPS_SMOKE_PIDS_LIMIT"} -p "$BUSY:8080" node:22-alpine \
  node -e "require('http').createServer((q,r)=>r.end('busy')).listen(8080)" >/dev/null 2>&1
awk -v busy="$BUSY" '{print} /^  caddy:$/ && !d { print "    ports:"; print "      - \"" busy ":8080\""; d = 1 }' "$ROOT/docker-compose.vps.yml" > "$INST/docker-compose.vps.yml"
(cd "$INST" && docker compose up -d --force-recreate caddy) >"$WORK/fail-up.out" 2>&1; rc=$?
[ "$rc" != 0 ] && ! caddy_running && ok "9A.9 a recriação falha no up e o proxy cai (código $rc)" || bad "9A.9 não falhou ($rc)"
doc_run "$A_RESTORE" >"$WORK/s2.out" 2>&1; rc=$?
[ "$rc" = 0 ] && ok "9A.10 volta A: bloco recolocado" || bad "9A.10 restore ($rc)"
doc_run "$B_PATCH" >"$WORK/s2.out" 2>&1; rc=$?
[ "$rc" = 0 ] && ok "9A.11 volta B: ajuste manual do compose reaplicado ao contrário" || bad "9A.11 patch ($rc)"
doc_run "$C_DOC" >"$WORK/c.out" 2>&1; rc=$?
sed 's/^/      /' "$WORK/c.out"
EXPECT_C="$(printf '%s' "$CUR_LINE" | sed 's|:docker-compose.vps.yml||')"
[ "$rc" = 0 ] && [ "$(grep '^COMPOSE_FILE=' "$INST/.env")" = "$EXPECT_C" ] && ok "9A.12 volta C: só o perfil saiu; late.yml e a ordem ficam ($EXPECT_C)" || bad "9A.12 .env: $(grep '^COMPOSE_FILE=' "$INST/.env") (código $rc)"
[ "$(grep -v '^COMPOSE_FILE=' "$INST/.env")" = "$(grep -v '^COMPOSE_FILE=' "$WORK/env.before-C")" ] && ok "9A.13 o resto do .env não mudou" || bad "9A.13 o .env mudou além da linha"
[ -z "$(ls "$INST"/.env.revert-* 2>/dev/null)" ] && ok "9A.14 o script não deixou cópia do .env para trás" || bad "9A.14 sobrou cópia do .env"
grep -q 'entradas posteriores (preservadas): late.yml' "$WORK/c.out" && ok "9A.15 a saída compara com o que o passo 3 gravou e nomeia late.yml como posterior" || bad "9A.15 sem a comparação"
ATUAL="$(cd "$INST" && sh docker/vps/resolve.sh atual)"
NETS="$(caddy_nets "$ATUAL" | tr '\n' ' ')"
has_word "$NETS" outro_default && has_word "$NETS" adscale_default && ok "9A.16 composição efetiva: o Caddy segue em outro_default (e em adscale_default, do ajuste manual): $NETS" || bad "9A.16 redes na composição efetiva: $NETS"
CTRL="$(caddy_nets "$(printf '%s' "$OLD_LINE" | sed 's/^[^=]*=//')" | tr '\n' ' ')"
has_word "$CTRL" outro_default && bad "9A.17 controle: repor a linha antiga também manteria outro_default" || ok "9A.17 controle: repor a linha antiga (o passo C anterior) perderia a rede de outro site: $CTRL"
reset_log
doc_run "$D_CHAIN" >"$WORK/s2.out" 2>&1; rc=$?
tail -3 "$WORK/s2.out" | cut -c1-160
[ "$rc" = 0 ] && ok "9A.18 volta D: o C repetido não muda nada, valida e recria" || bad "9A.18 D ($rc)"
caddy2="$(cid "$PROJECT" caddy)"
[ -n "$caddy2" ] && [ "$caddy2" != "$caddy1" ] && caddy_running && has_word "$(ctr_nets "$caddy2")" outro_default && has_word "$(ctr_nets "$caddy2")" adscale_default && ok "9A.19 o Caddy recriado está em outro_default e adscale_default, mesmo com a porta do perfil ainda ocupada" || bad "9A.19 redes do Caddy recriado: $(ctr_nets "$caddy2")"
wait_hosts decupa.test "$SSLIP_HOST" && ok "9A.20 decupa.test e $SSLIP_HOST respondem de novo" || bad "9A.20 hosts"
[ "$(net_id)" = "$net0" ] && [ "$(cid "$PROJECT" decupa)" = "$decupa0" ] && [ "$(cid "$ADSCALE_PROJECT" app)" = "$app0" ] \
  && [ "$("$REAL_DOCKER" ps -q --filter name=vpssmoke-other)" = "$other0" ] && [ "$("$REAL_DOCKER" network inspect outro_default --format '{{.Id}}')" = "$onet0" ] \
  && ok "9A.21 adscale_default, outro_default, Decupa, AdScale e o outro site não foram recriados" || bad "9A.21 algo foi recriado"
"$REAL_DOCKER" rm -f vpssmoke-busy >/dev/null 2>&1
cp "$ROOT/docker-compose.vps.yml" "$INST/docker-compose.vps.yml"

echo "(9B) parar antes de editar e de recriar; demais caminhos do passo C"
rv() { (cd "$INST" && sh docker/vps/revert-compose-file.sh "$@") >"$WORK/rv.out" 2>&1; }
mk() { # linha(s) do .env; registro: "-" = não existe, vazio = sem linha antes, ou a linha antiga
  { base_env; printf '%s\n' "$1"; } > "$INST/.env"; chmod 600 "$INST/.env"
  rm -f "$INST/compose-file.pre-adscale"
  case "${2--}" in -) ;; "") : > "$INST/compose-file.pre-adscale" ;; *) printf '%s\n' "$2" > "$INST/compose-file.pre-adscale" ;; esac
  cp -p "$INST/.env" "$WORK/env.snap"
}
envsame() { cmp -s "$INST/.env" "$WORK/env.snap"; }
noleft() { [ -z "$(ls "$INST"/.env.revert-* 2>/dev/null)" ]; }
V=docker-compose.vps.yml
# o compose do INST ainda tem o ajuste manual de rede reaplicado pela volta B: volta ao base
cp "$ROOT/docker-compose.yml" "$INST/docker-compose.yml"
cat > "$INST/late2.yml" <<'EOF2'
services:
  caddy:
    networks:
      - adscale
EOF2

# --- caminho normal e variações
mk "COMPOSE_FILE=docker-compose.yml:$V" ""
rv; rc=$?
{ base_env; } > "$WORK/env.expect"
[ "$rc" = 0 ] && cmp -s "$INST/.env" "$WORK/env.expect" && grep -q 'linha apagada' "$WORK/rv.out" && noleft && ok "9B.1 normal: a linha não existia antes e o que sobra é o padrão: linha apagada, resto do .env igual" || { bad "9B.1 ($rc)"; cat "$WORK/rv.out"; }
cp -p "$INST/.env" "$WORK/env.snap"; rv; rc=$?
[ "$rc" = 0 ] && envsame && grep -q 'nada a reverter' "$WORK/rv.out" && ok "9B.2 segunda execução: nada a reverter, .env intacto" || bad "9B.2 ($rc)"
mk "COMPOSE_FILE=docker-compose.yml:$V:late.yml" ""
rv; rc=$?
[ "$rc" = 0 ] && grep -qx 'COMPOSE_FILE=docker-compose.yml:late.yml' "$INST/.env" && noleft && ok "9B.3 a linha não existia antes mas há late.yml: a linha fica com o que sobra, não é apagada" || { bad "9B.3 ($rc)"; cat "$WORK/rv.out"; }
mk "COMPOSE_FILE=docker-compose.yml:docker-compose.gpu.yml:$V:late.yml:docker-compose.certs.yml" "COMPOSE_FILE=docker-compose.yml:docker-compose.gpu.yml"
rv; rc=$?
[ "$rc" = 0 ] && grep -qx 'COMPOSE_FILE=docker-compose.yml:docker-compose.gpu.yml:late.yml:docker-compose.certs.yml' "$INST/.env" && grep -q 'posteriores (preservadas): late.yml docker-compose.certs.yml' "$WORK/rv.out" && ok "9B.4 linha anterior com GPU: sai só o perfil; as entradas posteriores e a ordem ficam" || { bad "9B.4 ($rc)"; cat "$WORK/rv.out"; }
mk "export COMPOSE_FILE=\"docker-compose.yml:$V:late.yml\"" "export COMPOSE_FILE=docker-compose.yml"
rv; rc=$?
grep -qx 'export COMPOSE_FILE="docker-compose.yml:late.yml"' "$INST/.env" && [ "$rc" = 0 ] && ok "9B.5 'export' e aspas da linha são preservados" || { bad "9B.5 ($rc)"; cat "$INST/.env" | grep COMPOSE; }
mk "COMPOSE_FILE=docker-compose.yml:$V:late.yml" "COMPOSE_FILE=docker-compose.yml"
rv --dry-run; rc=$?
[ "$rc" = 0 ] && envsame && grep -q 'dry-run' "$WORK/rv.out" && ok "9B.6 --dry-run mostra o plano e não grava" || bad "9B.6 ($rc)"
mk "COMPOSE_FILE=docker-compose.yml:$V:late.yml" "-"
rv; rc=$?
[ "$rc" = 0 ] && grep -qx 'COMPOSE_FILE=docker-compose.yml:late.yml' "$INST/.env" && grep -q 'sem o registro' "$WORK/rv.out" && ok "9B.7 sem o registro do passo 3: só tira o perfil e mantém a linha" || { bad "9B.7 ($rc)"; cat "$WORK/rv.out"; }
mk "COMPOSE_FILE=docker-compose.yml:late.yml" "COMPOSE_FILE=docker-compose.yml"
rv; rc=$?
[ "$rc" = 0 ] && envsame && grep -q 'nada a reverter' "$WORK/rv.out" && ok "9B.8 o perfil não está na linha: nada a reverter, .env intacto" || bad "9B.8 ($rc)"

# --- paradas: nada editado, código 4
stops() { # descrição, código esperado (4), texto esperado na saída
  local d="$1" want="$2" txt="$3"
  [ "$rc" = "$want" ] && envsame && noleft && grep -q "$txt" "$WORK/rv.out" && ok "$d" || { bad "$d (código $rc)"; cat "$WORK/rv.out"; }
}
mk "COMPOSE_FILE=docker-compose.yml:late.yml" "COMPOSE_FILE=docker-compose.yml"
COMPOSE_FILE="docker-compose.yml:$V:late.yml" rv; rc=$?
stops "9B.9 PARA: o COMPOSE_FILE em uso vem do ambiente do shell, não do .env (código 4, .env intacto)" 4 'PAROU'
mk "COMPOSE_FILE=docker-compose.yml:$V:late.yml" "COMPOSE_FILE=docker-compose.yml"
COMPOSE_FILE="docker-compose.yml:$V:late.yml" rv; rc=$?
stops "9B.10 PARA: o ambiente do shell repete o valor e o resultado não confere; o .env é devolvido como estava (código 1)" 1 'devolvido como estava'
mk "COMPOSE_FILE=docker-compose.yml:$V
COMPOSE_FILE=docker-compose.yml:$V:late.yml" "COMPOSE_FILE=docker-compose.yml"
rv; rc=$?
stops "9B.11 PARA: duas linhas COMPOSE_FILE no .env (código 4)" 4 'duas\|2 linhas'
mk "COMPOSE_FILE=docker-compose.yml:$V:late.yml # ativado em 18/11" "COMPOSE_FILE=docker-compose.yml"
rv; rc=$?
stops "9B.12 PARA: comentário na linha (a linha não é o valor em uso) (código 4)" 4 'não é o valor em uso'
mk "COMPOSE_FILE=docker-compose.yml:$V:late.yml:$V" "COMPOSE_FILE=docker-compose.yml"
rv; rc=$?
stops "9B.13 PARA: o perfil aparece duas vezes (código 4)" 4 'aparece 2 vezes'
mk "COMPOSE_FILE=docker-compose.yml:$V:late.yml" "COMPOSE_FILE=docker-compose.yml:$V"
rv; rc=$?
stops "9B.14 PARA: o registro do passo 3 já tinha o perfil (não foi a migração) (código 4)" 4 'já tinha'
mk "COMPOSE_FILE=docker-compose.yml:$V:late2.yml" ""
(cd "$INST" && COMPOSE_FILE="docker-compose.yml:$V:late2.yml" "$REAL_DOCKER" compose config --quiet) >/dev/null 2>&1 && ok "9B.15a preparo: com o perfil, o late2.yml carrega" || bad "9B.15a preparo"
rv; rc=$?
stops "9B.15 PARA: sem o perfil o Compose não carrega o que sobra (late2.yml depende da rede do perfil) (código 4)" 4 'não carrega'
# a saída de uma parada diz o que fazer à mão e não manda repor a linha antiga
grep -q 'sem repor a linha antiga' "$WORK/rv.out" && ok "9B.16 a parada orienta a edição à mão sem repor a linha antiga" || bad "9B.16 mensagem"
# a cadeia do D não recria depois de uma parada
mk "COMPOSE_FILE=docker-compose.yml:$V:late2.yml" ""
reset_log
doc_run "$D_CHAIN" >"$WORK/s2.out" 2>&1; rc=$?
[ "$rc" = 4 ] && [ "$(ups)" = 0 ] && [ "$(calls ' run ')" = 0 ] && envsame && ok "9B.17 a cadeia D para no C: nenhum 'run' nem 'up' (código 4)" || { bad "9B.17 ($rc, ups=$(ups))"; show_calls; }
# restaura um .env válido para o encerramento
{ base_env; echo "COMPOSE_FILE=docker-compose.yml:docker-compose.smoke.yml$EXTRA:late.yml"; } > "$INST/.env"

echo
echo "resultado: $PASSES ok, $FAILS falhas"
[ "$FAILS" = 0 ]

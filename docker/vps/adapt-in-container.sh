#!/bin/sh
# Roda DENTRO do contêiner caddy (via check-config.sh), com as variáveis e as
# montagens do serviço: valida a configuração efetiva e imprime o JSON adaptado.
# `caddy validate` carrega a configuração de verdade (certificados referenciados
# por `tls <cert> <chave>`, módulos, políticas); só `caddy adapt` não pegaria um
# certificado ausente. Não sobe o Caddy, não pede certificado e não toca nos
# contêineres em uso. Códigos: 1 validação falhou, 3 perfil não ativo, 5 o
# entrypoint base mudou e não dá para trocar o `caddy run` com segurança.
# Com o argumento `atual` valida a configuração como ela está, com ou sem o
# perfil da VPS (é o que check-config.sh --atual usa para conferir a volta);
# sem ele exige o perfil.
set -eu

if [ "${1:-}" != atual ] && [ ! -f /usr/local/bin/decupa-vps-caddy-entrypoint.sh ]; then
  echo "perfil da VPS não está ativo (COMPOSE_FILE sem docker-compose.vps.yml)" >&2
  exit 3
fi
sed 's|^exec caddy run .*|caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >\&2 \&\& exec caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile --pretty|' \
  /usr/local/bin/decupa-caddy-entrypoint.sh > /tmp/base-entrypoint.sh
# Sem a troca, o entrypoint subiria o Caddy de verdade: não executa.
grep -q '^caddy validate ' /tmp/base-entrypoint.sh || {
  echo "ERRO: o entrypoint base não tem a linha 'exec caddy run' esperada; nada foi executado." >&2
  exit 5
}
if grep -q 'caddy run' /tmp/base-entrypoint.sh; then
  echo "ERRO: sobrou um 'caddy run' no entrypoint adaptado; nada foi executado." >&2
  exit 5
fi
if [ ! -f /usr/local/bin/decupa-vps-caddy-entrypoint.sh ]; then
  exec sh /tmp/base-entrypoint.sh
fi
sed 's|/usr/local/bin/decupa-caddy-entrypoint.sh|/tmp/base-entrypoint.sh|' \
  /usr/local/bin/decupa-vps-caddy-entrypoint.sh > /tmp/vps-entrypoint.sh
exec sh /tmp/vps-entrypoint.sh

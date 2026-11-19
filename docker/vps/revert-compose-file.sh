#!/bin/sh
# Passo C da volta (docs/implantacao-docker.md, "Se a ativação falhar"): tira do
# COMPOSE_FILE do .env só o que a ativação acrescentou, docker-compose.vps.yml, e
# deixa o resto da linha como está: entradas postas depois (um late.yml com a rede
# de outro site, por exemplo) e a ordem delas. Repor a linha antiga por inteiro
# descartaria essas entradas e o Caddy voltaria sem a rede delas.
#   sh docker/vps/revert-compose-file.sh --dry-run   mostra o que faria, sem gravar
#   sh docker/vps/revert-compose-file.sh             grava
# Usa o registro que o passo 3 guarda em compose-file.pre-adscale (a linha
# COMPOSE_FILE de antes, ou o arquivo vazio se não havia). Sem o registro só tira o
# perfil e mantém a linha. A linha só é apagada se não existia antes E o que sobra é
# exatamente a seleção padrão; senão ela fica com o que sobrou.
# Códigos: 0 feito ou nada a reverter; 4 PAROU sem editar nada (divergência que o
# script não sabe reconciliar: quem chama NÃO deve recriar o proxy); 1 o resultado
# não conferiu e o .env foi devolvido como estava; 2 uso.
set -eu

cd "$(dirname "$0")/../.."
PROFILE=docker-compose.vps.yml
RECORD=compose-file.pre-adscale

DRY=0
case "${1:-}" in
  --dry-run) DRY=1 ;;
  "") ;;
  *) echo "uso: sh docker/vps/revert-compose-file.sh [--dry-run]" >&2; exit 2 ;;
esac

stop() {
  echo "PAROU, nada foi alterado: $*" >&2
  echo "      Não recrie o proxy. Edite a linha COMPOSE_FILE à mão tirando só $PROFILE," >&2
  echo "      sem repor a linha antiga (ela descartaria entradas postas depois)." >&2
  exit 4
}

sep="$(sh docker/vps/resolve.sh sep)" || exit 1
current="$(sh docker/vps/resolve.sh atual)" || exit 1

items() { # lista -> uma entrada por linha, sem vazias
  _oi="$IFS"; IFS="$sep"; set -f
  for _f in $1; do [ -z "$_f" ] || printf '%s\n' "$_f"; done
  set +f; IFS="$_oi"
}
count_profile() { items "$1" | awk -v p="$PROFILE" '{ b = $0; sub(/.*\//, "", b); if (b == p) c++ } END { print c + 0 }'; }
without_profile() { items "$1" | awk -v p="$PROFILE" -v s="$sep" '{ b = $0; sub(/.*\//, "", b); if (b == p) next; out = out (out == "" ? "" : s) $0 } END { print out }'; }
unquote() { # valor -> valor sem as aspas que o cercam
  case "$1" in
    \"*\") _v="${1#\"}"; printf '%s' "${_v%\"}" ;;
    \'*\') _v="${1#\'}"; printf '%s' "${_v%\'}" ;;
    *) printf '%s' "$1" ;;
  esac
}
quote_of() { case "$1" in \"*\") printf '"' ;; \'*\') printf "'" ;; esac; }
env_re='^[[:space:]]*(export[[:space:]]+)?COMPOSE_FILE[[:space:]]*='

n="$(count_profile "$current")"
if [ "$n" = 0 ]; then
  echo "nada a reverter: o COMPOSE_FILE atual ($current) não tem $PROFILE."
  exit 0
fi
[ "$n" = 1 ] || stop "$PROFILE aparece $n vezes no COMPOSE_FILE atual ($current)."

# A linha do .env tem de ser a origem do valor em uso, sem ambiguidade.
lines=""
[ ! -f .env ] || lines="$(grep -nE "$env_re" .env || true)"
cnt=0
[ -z "$lines" ] || cnt="$(printf '%s\n' "$lines" | wc -l | tr -d ' ')"
[ "$cnt" != 0 ] || stop "o COMPOSE_FILE em uso ($current) não vem de uma linha do .env (ambiente do shell?)."
[ "$cnt" = 1 ] || stop "há $cnt linhas COMPOSE_FILE no .env."
ln="${lines%%:*}"
text="$(sed -n "${ln}p" .env)"
prefix="$(printf '%s\n' "$text" | sed -E "s/^(${env_re#^}).*/\\1/")"
raw="${text#"$prefix"}"
q="$(quote_of "$raw")"
[ "$(unquote "$raw")" = "$current" ] \
  || stop "a linha do .env ($text) não é o valor em uso ($current): comentário na linha, ambiente do shell ou escrita fora do comum."

# O que o passo 3 gravou: a seleção de antes (registro, ou o padrão) + o perfil.
hadline=unknown
old=""
if [ -f "$RECORD" ]; then
  oldline="$(cat "$RECORD")"
  if [ -z "$oldline" ]; then
    hadline=0
    old="docker-compose.yml"
    [ ! -f docker-compose.override.yml ] || old="$old${sep}docker-compose.override.yml"
  else
    hadline=1
    oldraw="${oldline#*=}"
    old="$(unquote "$oldraw")"
    [ "$(count_profile "$old")" = 0 ] \
      || stop "o registro do passo 3 ($oldline) já tinha $PROFILE: não foi a migração que o acrescentou."
  fi
  written="$old${sep}$PROFILE"
  wf="$(mktemp)"; cf="$(mktemp)"
  items "$written" > "$wf"; items "$current" > "$cf"
  later="$(awk 'NR == FNR { w[$0] = 1; next } !($0 in w)' "$wf" "$cf")"
  missing="$(awk 'NR == FNR { c[$0] = 1; next } !($0 in c)' "$cf" "$wf")"
  rm -f "$wf" "$cf"
  echo "gravado pela migração: $written"
  echo "em uso agora:          $current"
  [ -z "$later" ] || echo "entradas posteriores (preservadas): $(printf '%s' "$later" | tr '\n' ' ')"
  [ -z "$missing" ] || echo "entradas do registro que não estão mais lá (alteração posterior, não mexo): $(printf '%s' "$missing" | tr '\n' ' ')"
else
  echo "sem o registro $RECORD do passo 3: só tiro o perfil e mantenho a linha."
  echo "em uso agora: $current"
fi

remaining="$(without_profile "$current")"
default="docker-compose.yml"
[ ! -f docker-compose.override.yml ] || default="$default${sep}docker-compose.override.yml"

# O que sobra precisa carregar sozinho no Compose (um arquivo posterior pode
# depender de algo que só o perfil definia).
errf="$(mktemp)"
if ! COMPOSE_FILE="$remaining" COMPOSE_PATH_SEPARATOR="$sep" docker compose config --quiet 2>"$errf"; then
  msg="$(tail -n 3 "$errf" | tr '\n' ' ')"
  rm -f "$errf"
  stop "sem $PROFILE o Compose não carrega COMPOSE_FILE=$remaining ($msg)."
fi
rm -f "$errf"

if [ "$hadline" = 0 ] && [ "$remaining" = "$default" ]; then
  action=delete
  echo "COMPOSE_FILE: $current -> (linha apagada: não existia antes e o que sobra é a seleção padrão)"
else
  action=replace
  echo "COMPOSE_FILE: $current -> $remaining"
fi
[ "$DRY" = 0 ] || { echo "(--dry-run: nada foi gravado)"; exit 0; }

bk="$(mktemp .env.revert-bak.XXXXXX)"; newf="$(mktemp .env.revert-new.XXXXXX)"
trap 'rm -f "$bk" "$newf"' EXIT
cat .env > "$bk"
if [ "$action" = delete ]; then
  awk -v ln="$ln" 'NR != ln' .env > "$newf"
else
  NEWLINE="$prefix$q$remaining$q" awk -v ln="$ln" 'NR == ln { print ENVIRON["NEWLINE"]; next } { print }' .env > "$newf"
fi
cat "$newf" > .env
after="$(sh docker/vps/resolve.sh atual)" || after=""
want="$remaining"
if [ "$after" != "$want" ]; then
  cat "$bk" > .env
  echo "ERRO: depois de gravar, o Compose enxerga '$after' e não '$want'; o .env foi devolvido como estava." >&2
  exit 1
fi
echo "gravado: o Compose agora usa COMPOSE_FILE=$after"

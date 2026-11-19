#!/bin/sh
# Desfaz remove-manual-block.sh: recoloca, no fim do Caddyfile, o(s) bloco(s) que
# ele retirou, SEM restaurar o arquivo inteiro. Ajustes feitos no Caddyfile depois
# da remoção ficam como estão; só entra o texto dos blocos (a ordem dos sites não
# importa para o Caddy).
#   sh docker/vps/restore-manual-block.sh [--dry-run] [Caddyfile [bloco-removido]]
# O bloco é o Caddyfile.bloco-removido-<data UTC> mais recente ao lado do arquivo,
# salvo se outro for indicado. Guarda uma cópia (Caddyfile.bak-<data UTC>) antes
# de gravar e mostra a diferença. Não valida o Caddy nem recria nada: depois,
# rode sh docker/vps/check-config.sh --atual (ver o documento).
# Recusa SEM ALTERAR NADA quando um dos endereços do bloco já existe no
# Caddyfile (já recolocado, ou refeito à mão: código 4) ou quando as chaves de um
# dos arquivos não fecham (3). Sem bloco salvo: código 1.
set -eu

DRY=0
FILE=""
BLOCK=""
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    *) if [ -z "$FILE" ]; then FILE="$a"; else BLOCK="$a"; fi ;;
  esac
done
FILE="${FILE:-Caddyfile}"
[ -f "$FILE" ] || { echo "ERRO: $FILE não existe" >&2; exit 1; }
if [ -z "$BLOCK" ]; then
  # Os nomes terminam na data UTC (AAAAMMDDTHHMMSSZ): a ordem do nome é a do tempo.
  BLOCK="$(ls "$FILE".bloco-removido-* 2>/dev/null | sort | tail -n 1 || true)"
  [ -n "$BLOCK" ] || { echo "ERRO: não há $FILE.bloco-removido-* ao lado do arquivo; nada a recolocar." >&2; exit 1; }
fi
[ -f "$BLOCK" ] || { echo "ERRO: $BLOCK não existe" >&2; exit 1; }

here="$(cd "$(dirname "$0")" && pwd)"
cur="$(mktemp)"
blk="$(mktemp)"
tmp="$(mktemp)"
trap 'rm -f "$cur" "$blk" "$tmp"' EXIT
awk -f "$here/sites.awk" "$FILE" > "$cur" || { echo "ERRO: as chaves de $FILE não fecham; edite à mão." >&2; exit 3; }
awk -f "$here/sites.awk" "$BLOCK" > "$blk" || { echo "ERRO: as chaves de $BLOCK não fecham; edite à mão." >&2; exit 3; }
[ -s "$blk" ] || { echo "ERRO: $BLOCK não tem nenhum site; nada a recolocar." >&2; exit 1; }
dup="$(grep -Fx -f "$blk" "$cur" || true)"
if [ -n "$dup" ]; then
  echo "ERRO: $FILE já define: $(echo "$dup" | tr '\n' ' ')" >&2
  echo "      Nada foi alterado: recolocar o bloco duplicaria o site e o Caddy não subiria." >&2
  exit 4
fi

echo "bloco: $BLOCK (sites: $(tr '\n' ' ' < "$blk"))"
cat "$FILE" > "$tmp"
# Termina o arquivo com quebra de linha, deixa uma linha em branco e acrescenta o bloco.
[ ! -s "$tmp" ] || [ -z "$(tail -c 1 "$tmp")" ] || printf '\n' >> "$tmp"
printf '\n' >> "$tmp"
cat "$BLOCK" >> "$tmp"
if [ "$DRY" = 1 ]; then
  echo "(--dry-run: nada foi gravado)"
  diff -u "$FILE" "$tmp" || true
  exit 0
fi
backup="$FILE.bak-$(date -u +%Y%m%dT%H%M%SZ)"
[ ! -e "$backup" ] || { echo "ERRO: $backup já existe" >&2; exit 1; }
cp -p "$FILE" "$backup"
cat "$tmp" > "$FILE"
echo "cópia: $backup"
diff -u "$backup" "$FILE" || true

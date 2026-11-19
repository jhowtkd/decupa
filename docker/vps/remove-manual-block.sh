#!/bin/sh
# Remove do Caddyfile base o bloco manual do AdScale (roteiro antigo), que o
# perfil da VPS substitui. Mexe só nesse bloco: o resto do arquivo, inclusive
# ajustes locais e outros sites, fica byte a byte como está. Antes de gravar,
# guarda uma cópia ao lado (Caddyfile.bak-<data UTC>) e o texto do que retirou
# (Caddyfile.bloco-removido-<data UTC>, que restore-manual-block.sh recoloca).
#   sh docker/vps/remove-manual-block.sh [--dry-run | --check] [--host NOME]... [Caddyfile]
# --dry-run mostra o que seria retirado e não grava nada; --check só confere:
# sai com 10 se há algum bloco a retirar, com 0 se não há (não grava nada).
#
# QUAIS BLOCOS: o roteiro antigo escrevia o site em ADSCALE_HOST, cujo padrão era
# adscale.45-81-6-225.sslip.io. Por isso há dois nomes possíveis, e eles não se
# confundem:
#   domínio final  ADSCALE_DOMAIN como o Compose o interpreta (padrão
#                  adscaleapp.com): é o que o perfil define; um bloco manual
#                  com esse nome DUPLICA o site e o Caddy não sobe;
#   legado         adscale.45-81-6-225.sslip.io, mais cada --host NOME (se o
#                  ADSCALE_HOST da instalação foi outro): o perfil não o define;
#                  o bloco só sobraria como um segundo endereço do AdScale, e o
#                  endereço sslip deixa de responder quando ele sai.
# Os dois, um ou nenhum podem estar no arquivo; o script diz quais achou. Cada
# nome precisa casar EXATAMENTE com o endereço do site (sem caixa, esquema,
# caminho ou porta) e o bloco ter o formato do roteiro antigo: só
# `reverse_proxy <destino>` (app:3000 ou o destino do perfil) e, dentro dele, no
# máximo `transport http` com read_timeout e write_timeout. Não é bloco, e nada
# é apagado por causa disso: um comentário que cite o nome, um subdomínio
# (reports.adscaleapp.com), um curinga, ou outro site que use o mesmo destino.
# Retira o bloco inteiro (do endereço até a chave que o fecha). Um comentário
# que o precedia continua no arquivo.
# Recusa SEM ALTERAR NADA, para qualquer dos nomes, e pede edição manual:
#   2  o endereço do bloco lista mais de um nome (ex.: adscaleapp.com, www...);
#   3  as chaves do arquivo não fecham;
#   4  há mais de um bloco do mesmo nome, ou um bloco do nome tem outro destino
#      ou outras diretivas além do formato do roteiro.
set -eu

DRY=0
CHECK=0
FILE=Caddyfile
EXTRA_HOSTS=""
LEGACY_DEFAULT=adscale.45-81-6-225.sslip.io
want_host=0
for a in "$@"; do
  if [ "$want_host" = 1 ]; then
    EXTRA_HOSTS="$EXTRA_HOSTS $a"
    want_host=0
    continue
  fi
  case "$a" in
    --dry-run) DRY=1 ;;
    --check) CHECK=1 ;;
    --host) want_host=1 ;;
    *) FILE="$a" ;;
  esac
done
[ "$want_host" = 0 ] || { echo "ERRO: --host pede um nome" >&2; exit 1; }
[ -f "$FILE" ] || { echo "ERRO: $FILE não existe" >&2; exit 1; }
case "$FILE" in
  /*) ;;
  *) FILE="$PWD/$FILE" ;;
esac

cd "$(dirname "$0")/../.."
r="$(sh docker/vps/resolve.sh)" || exit 1
domain="$(printf '%s\n' "$r" | sed -n 's/^adscale_domain=//p')"
upstream="$(printf '%s\n' "$r" | sed -n 's/^adscale_upstream=//p')"

tmp="$(mktemp)"
blk="$(mktemp)"
trap 'rm -f "$tmp" "$blk"' EXIT
rc=0
verb=removido
[ "$CHECK" = 0 ] || verb=encontrado
awk -v domain="$domain" -v legacy="$LEGACY_DEFAULT$EXTRA_HOSTS" -v upstream="$upstream" -v bf="$blk" -v verb="$verb" '
  function trim(s) { sub(/^[ \t]+/, "", s); sub(/[ \t]+$/, "", s); return s }
  # Texto para análise: sem strings, sem {placeholders} e sem comentário.
  function clean(line,   t) {
    t = line
    gsub(/"[^"]*"/, "\"\"", t)
    gsub(/`[^`]*`/, "``", t)
    gsub(/\{[^{} \t]*\}/, "X", t)
    sub(/(^|[ \t])#.*$/, "", t)
    return trim(t)
  }
  function norm(a,   t) {
    t = tolower(a)
    sub(/^https?:\/\//, "", t)
    sub(/\/.*$/, "", t)
    sub(/:[0-9]+$/, "", t)
    return t
  }
  function normup(a,   t) {
    t = tolower(a)
    sub(/^https?:\/\//, "", t)
    return t
  }
  function refuse(code, msg) {
    print "ERRO: " msg > "/dev/stderr"
    failed = code
    exit
  }
  BEGIN {
    depth = 0; inexact = 0; removed = 0; nblk = 0
    ul = normup(upstream)
    # nomes a retirar: o domínio final e os legados (um nome que seja os dois
    # vale como domínio final). Cada um é normalizado como os endereços.
    T[norm(domain)] = "domínio final"
    n = split(legacy, lw, /[ \t]+/)
    for (i = 1; i <= n; i++) if (lw[i] != "" && !(norm(lw[i]) in T)) T[norm(lw[i])] = "legado"
  }
  {
    code = clean($0)
    o = code; nopen = gsub(/\{/, "", o)
    o = code; nclose = gsub(/\}/, "", o)

    if (inexact) {
      # dentro do bloco a retirar: confere o formato antes de descartar a linha
      print $0 >> bf
      if (code != "") {
        if (depth == 1 && code != "}") {
          split(code, w, /[ \t]+/)
          if (w[1] != "reverse_proxy") refuse(4, "o bloco de " cur " (linha " start ") tem a diretiva \"" w[1] "\", que o roteiro antigo não tinha; edite à mão.")
          args = code; sub(/^reverse_proxy[ \t]*/, "", args); sub(/[ \t]*\{$/, "", args)
          n = split(args, up, /[ \t]+/)
          if (args == "" || n != 1 || (normup(up[1]) != ul && normup(up[1]) != "app:3000")) refuse(4, "o bloco de " cur " (linha " start ") encaminha para \"" args "\"; o roteiro antigo usava app:3000 e o perfil usa " upstream "; edite à mão.")
          nrp++
        } else if (depth == 2 && code != "}") {
          if (code !~ /^transport[ \t]+http[ \t]*\{$/) refuse(4, "o bloco de " cur " (linha " start ") tem \"" code "\" dentro do reverse_proxy; edite à mão.")
        } else if (depth == 3 && code != "}") {
          if (code !~ /^(read_timeout|write_timeout)[ \t]+[^ \t]+$/) refuse(4, "o bloco de " cur " (linha " start ") tem \"" code "\" dentro do transport; edite à mão.")
        } else if (depth > 3) {
          refuse(4, "o bloco de " cur " (linha " start ") tem aninhamento que o roteiro antigo não tinha; edite à mão.")
        }
      }
      depth += nopen - nclose
      if (depth < 0) refuse(3, "as chaves do arquivo não fecham (linha " NR "); edite à mão.")
      if (depth == 0) {
        if (nrp != 1) refuse(4, "o bloco de " cur " (linha " start ") não tem exatamente um reverse_proxy; edite à mão.")
        inexact = 0; removed++; nblk++
        roles[T[curn]]++
        print verb " (" T[curn] ") " cur ": linhas " start "-" NR > "/dev/stderr"
      }
      next
    }

    if (depth == 0 && code != "") {
      if (code ~ /\{$/) {
        head = trim(substr(code, 1, length(code) - 1))
        full = (pend != "" ? pend " " head : head)
        pend = ""
        if (full != "" && substr(full, 1, 1) != "(" && substr(full, 1, 2) != "&(") {
          na = split(full, tok, /[ \t,]+/)
          hit = 0; cnt = 0; hn = ""; hname = ""
          for (i = 1; i <= na; i++) if (tok[i] != "") { cnt++; if (norm(tok[i]) in T) { hit = 1; hn = norm(tok[i]); hname = tok[i] } }
          if (hit) {
            if (cnt > 1) refuse(2, "o bloco da linha " NR " lista mais de um endereço (" full "); edite à mão.")
            if (hn in seen) refuse(4, "há mais de um bloco de " hname " (linhas " seen[hn] " e " NR "); edite à mão.")
            seen[hn] = NR
            inexact = 1; start = NR; nrp = 0; cur = hname; curn = hn
            if (nblk > 0) print "" >> bf
            print $0 >> bf
            depth += nopen - nclose
            next
          }
        }
      } else if (index(code, "{") > 0) {
        # `{` no meio da linha (bloco numa linha só): não é o formato que se
        # remove com segurança; se for o domínio, pede edição manual.
        na = split(substr(code, 1, index(code, "{") - 1), tok, /[ \t,]+/)
        for (i = 1; i <= na; i++) if (tok[i] != "" && (norm(tok[i]) in T)) refuse(4, "a linha " NR " define " tok[i] " numa linha só; edite à mão.")
        pend = ""
      } else if (code ~ /,$/) {
        pend = (pend != "" ? pend " " code : code)
      } else {
        pend = ""
      }
    }
    depth += nopen - nclose
    if (depth < 0) refuse(3, "as chaves do arquivo não fecham (linha " NR "); edite à mão.")
    print
  }
  END {
    if (failed) exit failed
    if (inexact || depth != 0) {
      print "ERRO: as chaves do arquivo não fecham; edite à mão." > "/dev/stderr"
      exit 3
    }
    if (removed == 0) {
      names = ""
      for (h in T) names = names (names == "" ? "" : ", ") h
      print "nada a remover: nenhum bloco de " names " em " FILENAME > "/dev/stderr"
    } else if (roles["domínio final"] > 0 && roles["legado"] > 0) {
      print "ATENÇÃO: o Caddyfile tem os dois blocos, o do domínio final e o legado; os dois entram nesta operação e os demais sites ficam como estão." > "/dev/stderr"
    }
  }
' "$FILE" > "$tmp" || rc=$?
[ "$rc" = 0 ] || exit "$rc"

if cmp -s "$FILE" "$tmp"; then
  exit 0
fi

if [ "$CHECK" = 1 ]; then
  exit 10
fi

if [ "$DRY" = 1 ]; then
  echo "(--dry-run: nada foi gravado)"
  diff -u "$FILE" "$tmp" || true
  exit 0
fi

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup="$FILE.bak-$stamp"
removed_blocks="$FILE.bloco-removido-$stamp"
[ ! -e "$backup" ] && [ ! -e "$removed_blocks" ] || { echo "ERRO: $backup ou $removed_blocks já existe" >&2; exit 1; }
cp -p "$FILE" "$backup"
cp -p "$blk" "$removed_blocks"
# cat preserva o arquivo (mesmo inode, dono e modo) que o compose monta.
cat "$tmp" > "$FILE"
echo "cópia: $backup"
echo "bloco retirado, para recolocar: $removed_blocks (sh docker/vps/restore-manual-block.sh)"
diff -u "$backup" "$FILE" || true

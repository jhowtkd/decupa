# Lista os endereços dos sites do nível 0 de um Caddyfile, um por linha, em
# minúsculas e sem esquema, caminho ou porta (a mesma normalização do
# remove-manual-block.sh). Ignora o bloco global, snippets e comentários.
# Sai com 3 se as chaves não fecham. Usado por restore-manual-block.sh.
function trim(s) { sub(/^[ \t]+/, "", s); sub(/[ \t]+$/, "", s); return s }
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
BEGIN { depth = 0; bad = 0 }
{
  code = clean($0)
  o = code; nopen = gsub(/\{/, "", o)
  o = code; nclose = gsub(/\}/, "", o)
  if (depth == 0 && code != "") {
    if (code ~ /\{$/) {
      head = trim(substr(code, 1, length(code) - 1))
      full = (pend != "" ? pend " " head : head)
      pend = ""
      if (full != "" && substr(full, 1, 1) != "(" && substr(full, 1, 2) != "&(") {
        na = split(full, tok, /[ \t,]+/)
        for (i = 1; i <= na; i++) if (tok[i] != "") print norm(tok[i])
      }
    } else if (index(code, "{") > 0) {
      na = split(substr(code, 1, index(code, "{") - 1), tok, /[ \t,]+/)
      for (i = 1; i <= na; i++) if (tok[i] != "") print norm(tok[i])
      pend = ""
    } else if (code ~ /,$/) {
      pend = (pend != "" ? pend " " code : code)
    } else {
      pend = ""
    }
  }
  depth += nopen - nclose
  if (depth < 0) bad = 1
}
END { if (bad || depth != 0) exit 3 }

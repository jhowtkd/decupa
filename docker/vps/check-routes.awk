# Confere, no JSON que o Caddy adaptou, a rota de cada produto. Uso:
#   awk -f check-routes.awk -v want=1800000000000 \
#       -v d1=<domínio> -v u1=<destino> -v n1=<nome> \
#       -v d2=<domínio> -v u2=<destino> -v n2=<nome> < adaptado.json
# Para cada produto, acha a rota de primeiro nível (apps.http.servers.<srv>.routes[])
# cujo match lista o domínio e exige, DENTRO dela: o domínio em uma só rota, um
# único destino (dial) igual ao esperado e read_timeout e write_timeout iguais a
# `want` (30 minutos em nanossegundos). Nada é contado no arquivo todo: outros
# sites (inclusive um terceiro válido) não entram na conta nem a satisfazem.
# d3/d4, se definidos, conferem também os dois hosts S3 com destino s3.
# Sai com 0 se as rotas passam; 1 com uma mensagem ERRO por falha.
# Lê JSON em qualquer formatação (pretty ou compacto) e funciona em mawk e gawk.

function leaf(isstr, val) {
  if (isstr && pending == "level" && toupper(val) == "DEBUG") debug_log = 1
  if (rid == "") return
  if (pending == "dial" && isstr) {
    nd[rid]++; dial[rid, nd[rid]] = val
  } else if (pending == "read_timeout") {
    nr[rid]++; rd[rid, nr[rid]] = val
  } else if (pending == "write_timeout") {
    nw[rid]++; wr[rid, nw[rid]] = val
  } else if (isstr && pending == "" && depth == 10 && path[10] == "host" && path[8] == "match") {
    nh[rid]++; host[rid, nh[rid]] = tolower(val)
  }
}

function check(d, u, name,    r, i, found, hit, ok, dl, got) {
  dl = tolower(d)
  found = 0
  for (r = 1; r <= nroutes; r++) {
    hit = 0
    for (i = 1; i <= nh[r]; i++) if (host[r, i] == dl) hit = 1
    if (hit) { found++; mine = r }
  }
  if (found != 1) {
    printf "ERRO: %s: %s aparece em %d rotas da configuração efetiva (esperado: 1).\n", name, d, found
    return 1
  }
  ok = 1
  if (nd[mine] != 1 || dial[mine, 1] != u) {
    got = "nenhum"
    if (nd[mine] >= 1) got = dial[mine, 1]
    if (nd[mine] > 1) got = got " e outros"
    printf "ERRO: %s: o destino da rota de %s é %s (esperado: %s).\n", name, d, got, u
    ok = 0
  }
  if (nr[mine] < 1) { printf "ERRO: %s: a rota de %s não define read_timeout.\n", name, d; ok = 0 }
  for (i = 1; i <= nr[mine]; i++) if (rd[mine, i] != want) {
    printf "ERRO: %s: read_timeout da rota de %s é %s (esperado: %s).\n", name, d, rd[mine, i], want; ok = 0; break
  }
  if (nw[mine] < 1) { printf "ERRO: %s: a rota de %s não define write_timeout.\n", name, d; ok = 0 }
  for (i = 1; i <= nw[mine]; i++) if (wr[mine, i] != want) {
    printf "ERRO: %s: write_timeout da rota de %s é %s (esperado: %s).\n", name, d, wr[mine, i], want; ok = 0; break
  }
  if (ok) printf "    %s: %s -> %s, read_timeout e write_timeout de 30 min\n", name, d, u
  return !ok
}

{ s = s $0 "\n" }

END {
  n = length(s); i = 1; depth = 0; pending = ""; rid = ""; nroutes = 0
  while (i <= n) {
    c = substr(s, i, 1)
    if (c == " " || c == "\t" || c == "\n" || c == "\r" || c == ",") { i++; continue }
    if (c == "\"") {
      j = i + 1; str = ""
      while (j <= n) {
        e = substr(s, j, 1)
        if (e == "\\") { str = str substr(s, j, 2); j += 2; continue }
        if (e == "\"") break
        str = str e; j++
      }
      i = j + 1
      k = i
      while (k <= n && (substr(s, k, 1) == " " || substr(s, k, 1) == "\t" || substr(s, k, 1) == "\n" || substr(s, k, 1) == "\r")) k++
      if (substr(s, k, 1) == ":") { pending = str; i = k + 1 }
      else { leaf(1, str); pending = "" }
      continue
    }
    if (c == "{" || c == "[") {
      depth++; path[depth] = pending; pending = ""
      # rota de primeiro nível: apps.http.servers.<srv>.routes[<i>]
      if (c == "{" && depth == 7 && path[6] == "routes" && path[4] == "servers" && path[3] == "http") {
        nroutes++; rid = nroutes
      }
      i++; continue
    }
    if (c == "}" || c == "]") {
      if (c == "}" && depth == 7 && rid != "") rid = ""
      depth--; pending = ""; i++; continue
    }
    # número, true, false, null
    j = i
    while (j <= n && substr(s, j, 1) !~ /[],} \t\n\r]/) j++
    leaf(0, substr(s, i, j - i)); pending = ""
    i = j
  }
  if (nroutes == 0) { print "ERRO: nenhuma rota HTTP na configuração adaptada."; exit 1 }
  if ((d3 != "" || d4 != "") && debug_log) {
    print "ERRO: use INFO ou superior com os hosts S3; DEBUG pode registrar URLs assinadas."
    exit 1
  }
  bad = check(d1, u1, n1)
  bad2 = check(d2, u2, n2)
  bad3 = d3 != "" ? check(d3, s3, "S3 privado") : 0
  bad4 = d4 != "" ? check(d4, s3, "S3 público") : 0
  exit (bad || bad2 || bad3 || bad4) ? 1 : 0
}

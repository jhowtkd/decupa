const $ = (id) => document.getElementById(id);
const date = (value) => new Date(value).toLocaleString("pt-BR");
const seconds = (value) => `${Number(value).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} s`;
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
async function request(url, options) {
  const response = await fetch(url, options);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || "Não foi possível falar com o Decupa.");
  return value;
}
function showError(error) { $("status").textContent = error.message; }
function fact(list, label, value) {
  if (value === null || value === undefined || value === "") return;
  const cell = element("dd");
  cell.append(value);
  list.append(element("dt", label), cell);
}
function card(entry, types) {
  const article = element("article", undefined, entry.tratado ? "done" : "");
  const meta = element("p", undefined, "meta");
  meta.append(element("strong", types[entry.tipo] ?? entry.tipo), element("span", entry.autor ?? "sem nome"), element("time", date(entry.criadoEm)));
  if (entry.tratado) meta.append(element("span", `Tratado por ${entry.tratado.por ?? "sem nome"} em ${date(entry.tratado.em)}`, "state"));
  article.append(meta, element("p", entry.texto, "text"));
  if (entry.item) {
    const range = entry.item.inicio === null || entry.item.fim === null ? "" : ` · ${seconds(entry.item.inicio)} a ${seconds(entry.item.fim)}`;
    article.append(element("blockquote", `Trecho que ${entry.item.fica ? "ficou" : "saiu"}${entry.item.fonteNome ? ` · ${entry.item.fonteNome}` : ""}${range}: ${entry.item.texto}`));
  }
  const context = entry.contexto;
  const facts = element("dl");
  fact(facts, "Projeto no Resolve", context.projetoResolve);
  if (context.trabalho) {
    const link = element("a", context.trabalho.id);
    link.href = `/projects/${encodeURIComponent(context.trabalho.id)}/`;
    const job = element("span");
    job.append(link, context.trabalho.revisao === null ? "" : ` · revisão ${context.trabalho.revisao}`, entry.temPlano ? " · plano de cortes no JSON" : " · plano dessa revisão indisponível");
    fact(facts, "Projeto no Decupa", job);
  }
  fact(facts, "Tela", context.tela);
  fact(facts, "Mídias", context.midias.map((media) => media.nome).join(", "));
  fact(facts, "Plugin", context.versoes.plugin);
  fact(facts, "Resolve", context.versoes.resolve);
  fact(facts, "Sistema", context.versoes.sistema);
  fact(facts, "Servidor", context.versoes.servidor);
  const download = element("a", "Baixar JSON");
  download.href = `/api/feedback/${entry.id}.json`;
  download.download = "";
  const toggle = element("button", entry.tratado ? "Reabrir" : "Marcar como tratado");
  toggle.type = "button";
  toggle.addEventListener("click", async () => {
    toggle.disabled = true;
    try {
      await request(`/api/feedback/${entry.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tratado: !entry.tratado }) });
      await load();
    } catch (error) { showError(error); toggle.disabled = false; }
  });
  const actions = element("div", undefined, "actions");
  actions.append(toggle, download);
  article.append(facts, actions);
  return article;
}
async function load() {
  const before = new URLSearchParams(location.search).get("antes");
  const { tipos, total, proxima, itens } = await request(before ? `/api/feedback?antes=${encodeURIComponent(before)}` : "/api/feedback");
  $("list").replaceChildren(...itens.map((entry) => card(entry, tipos)));
  const open = itens.filter((entry) => !entry.tratado).length;
  $("status").textContent = total === 0 ? "Nenhum feedback recebido ainda."
    : `${open} em aberto de ${itens.length}${total > itens.length ? ` nesta página · ${total} no total` : ""}.`;
  $("recent").hidden = !before;
  $("older").hidden = !proxima;
  if (proxima) $("older").href = `/feedback?antes=${encodeURIComponent(proxima)}`;
}
void load().catch(showError);

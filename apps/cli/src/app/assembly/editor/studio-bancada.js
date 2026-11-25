import { ZOOMS } from "./format.js";
import { STAGES, stepperState } from "./topbar.js";

const STAGE_IDS = new Set(STAGES.map((stage) => stage.id));

export const PAINEIS = {
  rail: { fixa: { edicao: "(min-width: 1100px)" }, padrao: "recolhido" },
  inspector: { fixa: { edicao: "(min-width: 1400px)", revisao: "(min-width: 1024px)" }, padrao: "fixo" },
};

export const PREFERENCIA = "decupa.studio.bancada.v1";
const MAX_PROJETOS = 30;
const ESCOLHAS = new Set(["fixo", "recolhido"]);

export function readPreferencia(storage) {
  let data = null;
  try {
    const raw = storage?.getItem(PREFERENCIA);
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  const etapas = new Map();
  if (data?.etapas && typeof data.etapas === "object" && !Array.isArray(data.etapas)) {
    for (const [projeto, etapa] of Object.entries(data.etapas)) {
      if (STAGE_IDS.has(etapa)) etapas.set(projeto, etapa);
    }
  }
  const paineis = {};
  for (const nome of Object.keys(PAINEIS)) {
    const escolha = data?.paineis?.[nome];
    if (ESCOLHAS.has(escolha)) paineis[nome] = escolha;
  }
  const zoom = ZOOMS.includes(data?.zoom) ? data.zoom : undefined;
  return { etapas, paineis, zoom };
}

export function writePreferencia(storage, mudanca) {
  const { etapas, paineis, zoom } = readPreferencia(storage);
  if (mudanca.projeto !== undefined) {
    etapas.delete(mudanca.projeto);
    etapas.set(mudanca.projeto, mudanca.etapa);
  }
  if (mudanca.painel !== undefined) paineis[mudanca.painel] = mudanca.escolha;
  const proximoZoom = mudanca.zoom !== undefined && ZOOMS.includes(mudanca.zoom) ? mudanca.zoom : zoom;
  const recentes = [...etapas].slice(-MAX_PROJETOS);
  try {
    storage?.setItem(PREFERENCIA, JSON.stringify({
      etapas: Object.fromEntries(recentes), paineis, ...(proximoZoom !== undefined ? { zoom: proximoZoom } : {}),
    }));
  } catch {
  }
}

function semMaterial(project) {
  return project != null && (project.assembly?.sources?.length ?? 0) === 0;
}

export function etapaDerivada(project) {
  if (semMaterial(project) || !project?.scenes?.length) return "materiais";
  return stepperState(project, null).find((item) => item.id === "entrega").locked ? "edicao" : "entrega";
}

export function estadoPainel(nome, etapa, { fixavel, escolha, aberto }) {
  const painel = PAINEIS[nome];
  if (!Object.hasOwn(painel.fixa, etapa)) return null;
  if (fixavel) return (escolha ?? painel.padrao) === "fixo" ? "fixo" : "recolhido";
  return aberto === nome ? "aberto" : "recolhido";
}

export function abaPorTecla(atual, key) {
  const ids = STAGES.map((stage) => stage.id);
  const index = ids.indexOf(atual);
  if (key === "Home") return ids[0];
  if (key === "End") return ids[ids.length - 1];
  if (index < 0) return null;
  if (key === "ArrowRight") return ids[(index + 1) % ids.length];
  if (key === "ArrowLeft") return ids[(index - 1 + ids.length) % ids.length];
  return null;
}

function localStore() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function projetoAtual() {
  return document.querySelector('meta[name="decupa-project-dir"]')?.getAttribute("content")
    || globalThis.location?.pathname || "";
}

export function mountBancada({
  state, setStage, paintStages,
  storage = localStore(),
  media = (query) => globalThis.matchMedia?.(query) ?? { matches: false },
  projeto = projetoAtual(),
}) {
  const body = document.body;
  const tabs = [...document.querySelectorAll("#stages [data-stage]")];
  const preferencia = readPreferencia(storage);
  const fixaveis = {};
  for (const [nome, painel] of Object.entries(PAINEIS)) {
    fixaveis[nome] = {};
    for (const [etapaDoPainel, query] of Object.entries(painel.fixa)) {
      fixaveis[nome][etapaDoPainel] = media(query);
      fixaveis[nome][etapaDoPainel].addEventListener?.("change", () => render());
    }
  }
  const fixavel = (nome) => fixaveis[nome][etapa]?.matches === true;
  const gravada = preferencia.etapas.get(projeto);
  let primeira = true;
  let decidir = gravada === undefined;
  let etapa = null;
  let aberto = null;

  const toggle = (nome) => document.querySelector('[data-painel="' + nome + '"]');
  const estado = (nome) => estadoPainel(nome, etapa, {
    fixavel: fixavel(nome), escolha: preferencia.paineis[nome], aberto,
  });

  function render() {
    if (aberto && estado(aberto) !== "aberto") aberto = null;
    for (const nome of Object.keys(PAINEIS)) {
      const atual = estado(nome);
      const button = toggle(nome);
      if (atual) body.dataset[nome] = atual;
      else delete body.dataset[nome];
      if (!button) continue;
      button.hidden = atual === null;
      button.setAttribute("aria-expanded", String(atual === "fixo" || atual === "aberto"));
      if (atual === "recolhido" && document.getElementById(nome)?.contains(document.activeElement)) button.focus();
    }
  }

  function placeEntrega() {
    const entrega = etapa === "entrega" && !semMaterial(state.get("project"));
    document.getElementById("texto").hidden = entrega;
    document.getElementById("textoHead").hidden = entrega;
    const delivery = document.getElementById("delivery");
    if (delivery) delivery.hidden = !entrega;
  }

  function show(next) {
    if (!STAGE_IDS.has(next)) return;
    if (next !== etapa) {
      aberto = null;
      if (etapa !== null) primeira = decidir = false;
    }
    etapa = next;
    body.dataset.stage = next;
    for (const tab of tabs) {
      const on = tab.dataset.stage === next;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      if (on) document.getElementById("bancada")?.setAttribute("aria-labelledby", tab.id);
    }
    placeEntrega();
    render();
    paintStages();
    if (!decidir) writePreferencia(storage, { projeto, etapa: next });
  }

  function alternar(nome) {
    const atual = estado(nome);
    if (atual === null) return;
    if (fixavel(nome)) {
      preferencia.paineis[nome] = atual === "fixo" ? "recolhido" : "fixo";
      aberto = null;
      writePreferencia(storage, { painel: nome, escolha: preferencia.paineis[nome] });
      render();
      return;
    }
    aberto = atual === "aberto" ? null : nome;
    render();
    if (aberto === nome) document.getElementById(nome)?.focus();
  }

  for (const nome of Object.keys(PAINEIS)) {
    toggle(nome)?.addEventListener("click", () => alternar(nome));
    const painel = document.getElementById(nome);
    painel?.addEventListener("focusout", (event) => {
      const destino = event.relatedTarget;
      if (aberto !== nome || !destino || painel.contains(destino) || destino === toggle(nome)) return;
      if (globalThis.getComputedStyle?.(painel).position === "static") return;
      aberto = null;
      render();
    });
  }
  document.getElementById("stages")?.addEventListener("keydown", (event) => {
    const tab = tabs.find((item) => item.contains(event.target));
    const next = tab ? abaPorTecla(tab.dataset.stage, event.key) : null;
    if (!next) return;
    event.preventDefault();
    tabs.find((item) => item.dataset.stage === next)?.focus();
    setStage(next);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !aberto || event.defaultPrevented || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    aberto = null;
    render();
  });
  if (preferencia.zoom !== undefined) state.set("zoomSequencia", preferencia.zoom);
  state.subscribe("zoomSequencia", (zoom) => writePreferencia(storage, { zoom }));
  state.subscribe("project", (project) => {
    placeEntrega();
    if (!primeira || !project) return;
    queueMicrotask(() => {
      if (!primeira) return;
      primeira = false;
      const atual = state.get("project");
      if (!decidir && !semMaterial(atual)) return;
      decidir = false;
      setStage(etapaDerivada(atual));
    });
  });

  return { show, initialStage: gravada ?? "materiais" };
}

export const MANIFESTO = "decupa.materiais.v1";
export const MAX_ITENS = 200;
const MAX_PROJETOS = 30;
const SHA = /^[0-9a-f]{64}$/;
const ESTADOS_GRAVADOS = new Set(["pendente", "enviado", "concluido"]);

function entradaValida(entrada) {
  if (!entrada || typeof entrada !== "object") return null;
  const { chave, nome, tamanho, ultimaModificacao, estado, sha256, mediaId } = entrada;
  if (typeof chave !== "string" || !chave || typeof nome !== "string") return null;
  if (!Number.isFinite(tamanho) || tamanho < 0 || !ESTADOS_GRAVADOS.has(estado)) return null;
  if (estado === "concluido" && !(typeof sha256 === "string" && SHA.test(sha256))) return null;
  if (estado === "enviado" && !(typeof mediaId === "string" && SHA.test(mediaId))) return null;
  return {
    chave, nome, tamanho, ultimaModificacao: Number.isFinite(ultimaModificacao) ? ultimaModificacao : 0, estado,
    ...(estado === "concluido" ? { sha256 } : {}), ...(estado === "enviado" ? { mediaId } : {}),
  };
}

export function lerManifesto(storage) {
  let data = null;
  try {
    const raw = storage?.getItem(MANIFESTO);
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  const projetos = new Map();
  if (data?.projetos && typeof data.projetos === "object" && !Array.isArray(data.projetos)) {
    for (const [projeto, itens] of Object.entries(data.projetos)) {
      if (!Array.isArray(itens)) continue;
      const validos = itens.map(entradaValida).filter(Boolean);
      if (validos.length) projetos.set(projeto, validos);
    }
  }
  return projetos;
}

export function aparar(itens, maximo = MAX_ITENS) {
  let lista = [...itens];
  while (lista.length > maximo) {
    const concluido = lista.findIndex((item) => item.estado === "concluido");
    if (concluido < 0) break;
    lista.splice(concluido, 1);
  }
  return lista.length > maximo ? lista.slice(-maximo) : lista;
}

export function gravarManifesto(storage, projeto, itens) {
  const projetos = lerManifesto(storage);
  projetos.delete(projeto);
  const proprios = aparar(itens.map(entradaValida).filter(Boolean));
  if (proprios.length) projetos.set(projeto, proprios);
  const recentes = [...projetos].slice(-MAX_PROJETOS);
  try {
    if (recentes.length) storage?.setItem(MANIFESTO, JSON.stringify({ projetos: Object.fromEntries(recentes) }));
    else storage?.removeItem(MANIFESTO);
  } catch {
  }
}

export const RESERVA_PERDIDA = "A edição passou para outra aba ou pessoa. O envio parou; assuma a edição e retome.";
export const IMPRESSAO_REPETIDA = "Outro arquivo com o mesmo nome, tamanho e data já está na fila. Renomeie um deles para enviar.";
export const IMPRESSAO_CONCLUIDA = "Mesmo nome, tamanho e data de um arquivo já enviado. Se for outro arquivo, renomeie-o para enviar.";

export function quedaDeConexao(erro) {
  return erro?.name === "TypeError";
}

export function mensagemDeErro(erro, modo) {
  const status = erro?.status;
  if (quedaDeConexao(erro)) {
    return modo === "equipe"
      ? "Conexão interrompida. Retome o envio para continuar de onde parou."
      : "Conexão interrompida. Retome o envio; este arquivo recomeça do início.";
  }
  if (erro?.dono) return RESERVA_PERDIDA;
  if (status === 413) return "Este arquivo passa do tamanho máximo permitido.";
  if (status === 507) return "Não há espaço suficiente para guardar este arquivo. Libere espaço e tente de novo.";
  if (status === 503 && erro?.code === "UPLOAD_CAPACITY_UNAVAILABLE") {
    return "Não foi possível verificar o espaço disponível no volume de Mídias. Tente de novo em instantes.";
  }
  if (status === 404 && modo === "equipe") return "O envio expirou no servidor. Tente de novo para enviar do começo.";
  if (status === 409) return "O projeto mudou durante o envio. Tente de novo.";
  return erro?.message || "Não foi possível enviar este arquivo.";
}

export function motivoInvalido(arquivo) {
  if (!arquivo?.size) return "Arquivo vazio: escolha um vídeo ou um áudio.";
  if (/^(image|text)\//.test(arquivo.type || "")) return "Não é vídeo nem áudio: escolha outro arquivo.";
  return null;
}

function pct(valor) {
  return Math.max(0, Math.min(100, Math.round(Number(valor) || 0)));
}

export function textoDoItem(item, { pausado, modo }) {
  switch (item.estado) {
    case "aguardando": return pausado ? "Aguardando · envio pausado" : "Aguardando envio";
    case "enviando":
      if (modo !== "equipe") return "Enviando…";
      if (item.fase === "importing") return "Importando para o acervo";
      if (item.fase === "verifying") return "Verificando";
      return "Enviando · " + pct(item.percent) + "%";
    case "adicionando": return "Adicionando ao projeto…";
    case "pausado":
      if (item.mediaId) return "Pausado · falta adicionar ao projeto";
      return item.percent != null ? "Pausado · " + pct(item.percent) + "%" : "Pausado";
    case "erro": return item.mediaId ? "Enviado · falta adicionar ao projeto" : "Falhou";
    case "sem-arquivo":
      if (item.mediaId) return "Enviado · falta adicionar ao projeto";
      return item.percent != null ? "Interrompido · " + pct(item.percent) + "% enviado" : "Não enviado";
    default:
      if (item.reconhecido) return "Já no projeto · não reenviado";
      if (item.reuso === "projeto") return "Já estava no projeto";
      return item.reuso === "acervo" ? "No projeto · Mídia reaproveitada" : "No projeto";
  }
}

export function acoesDoItem(item) {
  if (item.estado === "pronto" || item.estado === "adicionando") return [];
  if (item.estado === "enviando") return ["remover"];
  const acoes = [];
  if (item.mediaId && (item.estado === "erro" || item.estado === "sem-arquivo")) acoes.push("adicionar");
  else if (item.estado === "erro" && item.arquivo && !item.invalido) acoes.push("tentar");
  acoes.push("remover");
  return acoes;
}

export function textoDoResumo(visao) {
  const { total, prontos, semArquivo, erros } = visao.contagem;
  if (!total) return "";
  const partes = [prontos + " de " + total + " no projeto"];
  const ativo = visao.itens.find((item) => item.estado === "enviando" || item.estado === "adicionando");
  if (ativo) partes.push("enviando " + ativo.nome);
  else if (visao.pausado && visao.contagem.pendentes) partes.push(visao.motivoDaPausa || "envio pausado");
  if (semArquivo) partes.push(semArquivo + (semArquivo === 1 ? " espera o arquivo" : " esperam o arquivo"));
  if (erros) partes.push(erros + " com falha");
  return partes.join(" · ");
}

/**
 * Estado da fila. Os transportes chegam prontos:
 * - `enviar(item, { onProgress })`: no modo equipe devolve `{ mediaId, deduplicado }`
 *   (o cliente retomável de hoje); no local, `{ sha256, reaproveitada }` já com a
 *   fonte no projeto. Pausa chega como erro `UploadPausedError`; Reserva perdida,
 *   como erro com `dono`; queda de conexão, como `TypeError` do fetch.
 * - `adicionar(mediaId)`: só no modo equipe, `POST project/media` → `{ sha256, reaproveitada }`.
 * - `pausar(item)`: para o envio em voo do item. O parcial fica no servidor e o
 *   Retomar segue pelo offset (no modo local, o arquivo recomeça).
 * - `cancelar(item)`: para o envio do item e apaga o parcial no servidor.
 * - `parcial(entrada)`: percentual já enviado de um pendente (decupa.uploads.v1) ou null.
 * - `fontes()`: sha256 das fontes do projeto agora (Set), ou null antes do primeiro projeto.
 * @param {object} config
 * @param {"equipe"|"local"} config.modo
 * @param {(file: any) => string} config.chaveDoArquivo
 * @param {any} config.enviar
 * @param {any} [config.adicionar]
 * @param {any} [config.pausar]
 * @param {any} [config.cancelar]
 * @param {any} [config.parcial]
 * @param {() => Set<string> | null} config.fontes
 * @param {any} [config.storage]
 * @param {string} config.projeto
 * @param {(visao: any) => void} [config.onChange]
 */
export function criarFila({
  modo, chaveDoArquivo, enviar, adicionar = async () => { throw new Error("sem acervo"); },
  pausar: pausarEnvio = () => {}, cancelar = async () => {}, parcial = () => null,
  fontes, storage, projeto, onChange = () => {},
}) {
  let itens = [];
  let ativo = null;
  const cancelando = new Set();
  let pausado = false;
  let motivoDaPausa = null;
  let restaurada = false;
  let repetidos = 0;
  let gravado = "";

  const noProjeto = (sha256) => Boolean(sha256) && fontes()?.has(sha256) === true;

  function novoItem(arquivo, chave) {
    return {
      chave, nome: arquivo.name, tamanho: arquivo.size, ultimaModificacao: arquivo.lastModified || 0,
      arquivo, estado: "aguardando", fase: null, percent: null, mensagem: null,
      mediaId: null, sha256: null, reuso: null, reconhecido: false, invalido: false, removido: false,
    };
  }

  function contagem() {
    const conta = (estado) => itens.filter((item) => item.estado === estado).length;
    const prontos = conta("pronto");
    return {
      total: itens.length, prontos, semArquivo: conta("sem-arquivo"), erros: conta("erro"),
      pendentes: itens.length - prontos - conta("sem-arquivo") - conta("erro"),
    };
  }

  function instantanea() {
    const visao = {
      modo, pausado, motivoDaPausa: pausado ? motivoDaPausa : null, ativo: Boolean(ativo),
      contagem: contagem(),
      podeLimpar: itens.some((item) => item.estado === "pronto"),
      precisaArquivo: itens.some((item) => item.estado === "sem-arquivo" && !item.mediaId),
      itens: itens.map((item) => ({
        chave: item.chave, nome: item.nome, estado: item.estado, fase: item.fase,
        percent: item.percent, mensagem: item.mensagem, reconhecido: item.reconhecido,
        texto: textoDoItem(item, { pausado, modo }),
        acoes: acoesDoItem(item),
      })),
    };
    const pendentes = itens.some((item) => item.estado === "aguardando" || item.estado === "pausado");
    visao.podePausar = !pausado && (Boolean(ativo) || pendentes);
    visao.podeRetomar = pausado && pendentes;
    visao.resumo = textoDoResumo(visao);
    return visao;
  }

  function entradas() {
    return itens.filter((item) => !item.invalido).map((item) => ({
      chave: item.chave, nome: item.nome, tamanho: item.tamanho, ultimaModificacao: item.ultimaModificacao,
      estado: item.estado === "pronto" ? "concluido" : item.mediaId ? "enviado" : "pendente",
      ...(item.estado === "pronto" ? { sha256: item.sha256 } : {}),
      ...(item.estado !== "pronto" && item.mediaId ? { mediaId: item.mediaId } : {}),
    }));
  }

  function persistir() {
    if (!restaurada) return;
    const lista = entradas();
    const serial = JSON.stringify(lista);
    if (serial === gravado) return;
    gravado = serial;
    gravarManifesto(storage, projeto, lista);
  }

  function notificar() {
    persistir();
    onChange(instantanea());
  }

  function progredir(item, valor) {
    if (item.removido || ativo !== item) return;
    item.percent = pct(valor.percent);
    item.fase = valor.state ?? null;
    onChange(instantanea());
  }

  function proximo() {
    if (pausado || ativo || !restaurada) return;
    const seguinte = itens.find((item) => item.estado === "aguardando" && !cancelando.has(item.chave));
    if (seguinte) void iniciar(seguinte);
  }

  async function iniciar(item) {
    ativo = item;
    Object.assign(item, { mensagem: null, fase: null });
    if (item.mediaId) {
      await associar(item);
      return;
    }
    item.estado = "enviando";
    if (item.percent == null && modo === "equipe") item.percent = 0;
    notificar();
    let resultado;
    try {
      resultado = await enviar(item, { onProgress: (valor) => progredir(item, valor) });
    } catch (erro) {
      falhar(item, erro);
      return;
    }
    if (item.removido) return;
    if (modo === "equipe") {
      item.mediaId = resultado.mediaId;
      item.reuso = resultado.deduplicado ? "acervo" : null;
      item.arquivo = null;
      await associar(item);
      return;
    }
    concluir(item, resultado);
  }

  async function associar(item) {
    item.estado = "adicionando";
    notificar();
    let resultado;
    try {
      resultado = await adicionar(item.mediaId);
    } catch (erro) {
      if (item.removido) return;
      if (ativo === item) ativo = null;
      if (erro?.dono || quedaDeConexao(erro)) {
        pararSozinha(item, mensagemDeErro(erro, modo));
      } else {
        item.estado = "erro";
        item.mensagem = "O arquivo já está no acervo, mas não entrou no projeto: "
          + (erro?.message || String(erro)) + ". Adicione de novo; nada é reenviado.";
      }
      notificar();
      proximo();
      return;
    }
    concluir(item, resultado);
  }

  function concluir(item, resultado) {
    if (item.removido) return;
    if (ativo === item) ativo = null;
    Object.assign(item, {
      estado: "pronto", sha256: resultado.sha256, percent: 100, fase: null, mensagem: null,
      mediaId: null, arquivo: null, reconhecido: false,
      reuso: resultado.reaproveitada ? "projeto" : item.reuso,
    });
    notificar();
    proximo();
  }

  function pararSozinha(item, mensagem) {
    item.estado = "pausado";
    item.mensagem = mensagem;
    pausado = true;
    motivoDaPausa = mensagem;
  }

  function falhar(item, erro) {
    if (item.removido) return;
    if (ativo === item) ativo = null;
    item.fase = null;
    if (modo !== "equipe") item.percent = null;
    if (erro?.name === "UploadPausedError") {
      item.estado = pausado ? "pausado" : "aguardando";
    } else if (erro?.dono || quedaDeConexao(erro)) {
      pararSozinha(item, mensagemDeErro(erro, modo));
    } else {
      item.estado = "erro";
      item.mensagem = mensagemDeErro(erro, modo);
    }
    notificar();
    proximo();
  }

  function adicionarArquivos(arquivos) {
    let novos = 0;
    const nestaEscolha = new Set();
    function repetido(arquivo, chave) {
      repetidos += 1;
      itens.push({
        ...novoItem(arquivo, chave + "\u0000repetido-" + repetidos),
        estado: "erro", mensagem: IMPRESSAO_REPETIDA, invalido: true,
      });
    }
    for (const arquivo of arquivos) {
      const chave = chaveDoArquivo(arquivo);
      if (nestaEscolha.has(chave)) {
        repetido(arquivo, chave);
        continue;
      }
      nestaEscolha.add(chave);
      const existente = itens.find((item) => item.chave === chave);
      if (existente) {
        if (existente.estado === "pronto") {
          if (noProjeto(existente.sha256)) {
            existente.reconhecido = true;
            existente.mensagem = IMPRESSAO_CONCLUIDA;
            continue;
          }
          Object.assign(existente, novoItem(arquivo, chave));
          novos += 1;
          continue;
        }
        if (existente.estado === "sem-arquivo" || existente.estado === "erro" || existente.estado === "pausado") {
          if (existente.invalido) continue;
          existente.arquivo = arquivo;
          if (existente.estado !== "pausado" || pausado === false) {
            Object.assign(existente, { estado: "aguardando", mensagem: null });
          }
          novos += 1;
          continue;
        }
        repetido(arquivo, chave);
        continue;
      }
      const item = novoItem(arquivo, chave);
      const motivo = motivoInvalido(arquivo);
      if (motivo) Object.assign(item, { estado: "erro", mensagem: motivo, invalido: true });
      else novos += 1;
      itens.push(item);
    }
    notificar();
    proximo();
    return novos;
  }

  function restaurar() {
    if (restaurada || fontes() == null) return;
    restaurada = true;
    const salvos = lerManifesto(storage).get(projeto) || [];
    for (const salvo of salvos) {
      if (itens.some((item) => item.chave === salvo.chave)) continue;
      const base = novoItem({ name: salvo.nome, size: salvo.tamanho, lastModified: salvo.ultimaModificacao }, salvo.chave);
      base.arquivo = null;
      if (salvo.estado === "concluido") {
        if (!noProjeto(salvo.sha256)) continue;
        itens.push({ ...base, estado: "pronto", sha256: salvo.sha256, percent: 100 });
      } else if (salvo.estado === "enviado") {
        if (noProjeto(salvo.mediaId)) itens.push({ ...base, estado: "pronto", sha256: salvo.mediaId, percent: 100 });
        else itens.push({ ...base, estado: "sem-arquivo", mediaId: salvo.mediaId, percent: 100 });
      } else {
        const ja = parcial(salvo);
        itens.push({ ...base, estado: "sem-arquivo", percent: ja == null ? null : pct(ja) });
      }
    }
    notificar();
    proximo();
  }

  function sincronizar() {
    if (fontes() == null) return;
    if (!restaurada) {
      restaurar();
      return;
    }
    const antes = itens.length;
    itens = itens.filter((item) => item.estado !== "pronto" || noProjeto(item.sha256));
    if (itens.length !== antes) notificar();
  }

  /**
   * Para a fila. `motivo` diz por que, quando não foi a pessoa (ex.: a Reserva
   * passou para outra aba). Sem nada correndo nem esperando, não há o que parar:
   * a próxima escolha de arquivos começa direto.
   * @param {{ motivo?: string | null }} [opcoes]
   */
  function pausar({ motivo = null } = {}) {
    if (pausado) return;
    const pendente = itens.some((item) => item.estado === "aguardando" || item.estado === "pausado");
    if (!ativo && !pendente) return;
    pausado = true;
    motivoDaPausa = motivo;
    if (ativo && ativo.estado === "enviando") pausarEnvio(ativo);
    notificar();
  }

  function retomar() {
    pausado = false;
    motivoDaPausa = null;
    for (const item of itens) {
      if (item.estado === "pausado" && (item.arquivo || item.mediaId)) Object.assign(item, { estado: "aguardando", mensagem: null });
    }
    notificar();
    proximo();
  }

  async function cancelarEnvio(item) {
    try {
      await cancelar(item);
    } catch {
    } finally {
      cancelando.delete(item.chave);
      proximo();
    }
  }

  function remover(chave) {
    const item = itens.find((outro) => outro.chave === chave);
    if (!item || item.estado === "adicionando") return;
    item.removido = true;
    if (ativo === item) ativo = null;
    if (!item.mediaId && item.estado !== "pronto" && !item.invalido && !cancelando.has(item.chave)) {
      cancelando.add(item.chave);
      void cancelarEnvio(item);
    }
    itens = itens.filter((outro) => outro !== item);
    notificar();
    proximo();
  }

  function tentarDeNovo(chave) {
    const item = itens.find((outro) => outro.chave === chave);
    if (!item || item.invalido) return;
    if (item.estado !== "erro" && !(item.estado === "sem-arquivo" && item.mediaId)) return;
    if (!item.arquivo && !item.mediaId) return;
    Object.assign(item, { estado: "aguardando", mensagem: null });
    notificar();
    proximo();
  }

  function limparConcluidos() {
    itens = itens.filter((item) => item.estado !== "pronto");
    notificar();
  }

  return {
    instantanea,
    adicionarArquivos,
    restaurar,
    sincronizar,
    pausar,
    retomar,
    remover,
    tentarDeNovo,
    limparConcluidos,
    emAndamento: () => Boolean(ativo),
  };
}

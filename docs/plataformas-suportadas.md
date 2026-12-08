# Plataformas suportadas e cobertura de CI

O alvo de certificação do servidor é **Linux, Ubuntu 24.04, na VPS/Docker**.
A cada PR e push em `main`, a suíte básica ([ci-suite.yml](../.github/workflows/ci-suite.yml):
lint, typecheck, smoke, a suíte JavaScript/TypeScript completa e os testes
Python com mocks) roda só em Linux, no [ci.yml](../.github/workflows/ci.yml):
Ubuntu 24.04 no runner hospedado do GitHub (`ubuntu-24.04`), mais o e2e no
mesmo tipo de runner (ver [Runner do CI](#runner-do-ci-08122026)). Esse é o
único workflow que verifica o servidor a cada commit. A
[integração Resolve para Windows](resolve-windows.md) tem um workflow separado
para o instalador. Não há job de CI no macOS desde 03/11/2026
(ver [Verificação só em Linux](#verificação-só-em-linux-03112026)).

Os testes Python do render rodam no job Linux (dependem de `ps` e sinais
POSIX). A certificação exige o job correspondente verde; configurar um job não
é evidência de aprovação.

| Ambiente | Estatuto | Cobertura e pendências |
| --- | --- | --- |
| Linux / Ubuntu 24.04 | Alvo certificado do servidor VPS/Docker | Node 22 e FFmpeg do Ubuntu, mesma base do Dockerfile. A suíte ordinária inclui sincronismo AV, Drive/R2 e sidecars com mocks. Cada run registra as versões efetivas de Node, pnpm, Python, FFmpeg e ffprobe no log e no resumo do job. |
| macOS | Sem verificação automática | Sem job de CI desde 03/11/2026: o Decupa roda em Linux. O aceite histórico do setup está no [guia](setup/GUIA.md#6-situação-por-plataforma). A fila de preparação falhou no SHA auditado; isso ficou sem diagnóstico de causa. |
| Windows nativo | Servidor não suportado | O [CI do instalador Resolve](resolve-windows.md) não valida o servidor no Windows. Para o servidor, ver os limites no [guia de setup](setup/GUIA.md#6-situação-por-plataforma). |
| WSL2 | Avaliação sem homologação própria | O job Linux não certifica integração de caminhos, Python ou Resolve com o host Windows. Ver os limites no [guia de setup](setup/GUIA.md#6-situação-por-plataforma). |

O CI básico usa fixtures FFmpeg/lavfi e mocks de fala/visão, sem credenciais
reais nem download de modelos. O gold do motor se pula se o motor não estiver
instalado; os testes de render preparam o bundle offline em etapa posterior.
Isso não certifica inferência real, aceleração GPU/VideoToolbox nem integração
com Resolve. O [workflow Docker](../.github/workflows/docker.yml) mantém o smoke
do compose CPU e o build CUDA próprios; execução real em GPU requer a prova
descrita na [implantação](implantacao-docker.md).

## Triagem da referência auditada

O [run 39031838718](https://github.com/jhowtkd/decupa/actions/runs/39031838718)
testou `22bfd8a1e823fd026d91b4d07f931c82ee1d054f` em 17/10/2026:

| Job | Falhas observadas | Tratamento |
| --- | --- | --- |
| macOS | 1 em `project-new-http.test.ts`: preparo não entrou na fila global | Pendência conhecida de preparação. Não foi demonstrado que seja exclusiva do macOS; se reproduzir no Linux, é falha do alvo de produção também. |
| Windows | 1 em `drive-upload.test.ts`, 6 em `r2-upload.test.ts`, 1 em `pipeline-sidecar.test.ts` | Registro histórico: lacunas de compatibilidade Windows, hoje fora do suporte. O resultado desse job sozinho não demonstra oito defeitos de produção na VPS. Drive/R2 e sidecar continuam obrigatórios e bloqueantes no job Linux. |

Não se removem testes, não se usa `continue-on-error` e não se relaxa a
tolerância AV para tornar verde um sistema suportado. Falhas também reproduzidas
no Linux são tratadas como falhas do alvo suportado. Um job Linux vermelho
permanece vermelho até correção; a triagem acima delimita a evidência e não o
isenta. Os jobs de macOS e Windows dessa tabela não existem mais desde
03/11/2026.

## Conclusão do CI só pelo Linux (03/11/2026)

Até 03/11/2026 os três sistemas rodavam no mesmo workflow `ci`, e o
`continue-on-error` cobria só o Windows. Duas consequências na `main`:

- O macOS foi **cancelado**, não reprovado, nos runs
  [449](https://github.com/jhowtkd/decupa/actions/runs/41670613639) e
  [451](https://github.com/jhowtkd/decupa/actions/runs/41673468742): o job
  nunca recebeu máquina (`runner_name` vazio, nenhum passo) e terminou 15 min
  depois com a anotação "The job was not acquired by Runner of type hosted even
  after multiple attempts", ao lado de "Due to capacity constraints, jobs
  targeting macOS arm64 runners may experience longer queue times". Falta de
  capacidade dos runners macOS do GitHub, não falha do código; mesmo assim o
  cancelamento reprovou o `ci` com Linux e e2e verdes.
- No [run 443](https://github.com/jhowtkd/decupa/actions/runs/41644720331)
  (merge do #206) a falha real do Linux ficou ao lado da falha esperada do
  Windows. A causa foi disco: o runner hospedado tinha 72 GB com 12 GiB livres,
  e o `space.ts` exige 15 GiB, então 91 testes receberam 507; o e2e, no mesmo tipo de
  runner com 12 GiB livres, não concluiu a exportação. O #209 (limpeza de disco) e o Boat CI resolveram.

Com o #211 o `ci` passou a conter só jobs Linux, e macOS e Windows foram para
um workflow informativo, `ci-plataformas.yml`, com os mesmos passos do
`ci-suite.yml`.

## Verificação só em Linux (03/11/2026)

Em 03/11/2026 Jhonatan decidiu: "o Decupa roda no Linux, então pode tirar essas
conferências de Mac e do Windows". O `ci-plataformas.yml` foi removido, e o
`ci-suite.yml` deixou de ter entradas e condições para macOS e Windows, sem
mudar nenhum passo da suíte Linux. A verificação automática passa a ser só
Linux: Ubuntu 24.04 no runner `boat`, nos jobs `test (ubuntu-24.04) / suíte` e
`e2e` do `ci`. Windows nativo continua fora do escopo (decisão de 30/10/2026).

## Runner do CI (08/12/2026)

De 06/12 a 08/12/2026 nenhum job do `ci` foi iniciado no runner `boat`: as
execuções ficaram na fila até o limite de 24 horas do GitHub e foram
canceladas, inclusive a da `main` em `19741a3`. Em 08/12/2026 Jhonatan
autorizou trocar o runner. Os jobs `test (ubuntu-24.04) / suíte` e `e2e` passam
a rodar em `ubuntu-24.04`, hospedado pelo GitHub, com os mesmos passos. O passo
"liberar disco do runner" volta a valer nesses jobs, porque o `space.ts` exige
15 GiB livres.

## Sincronismo no corte duro

A fixture de flashes/bipes em `scripts/segment-timing.test.ts` mantém o limite
de **menos de um quadro a 30 fps (33,3333 ms)** e confere duração, quantidade
de eventos e desvio após 5 e 20 cortes. O teste negativo mantém o antigo
`make_zero`, que acrescentava folga a cada segmento.

O desvio de 45,1875 ms no SHA auditado ocorre na junção: os segmentos isolados
estão sincronizados, mas o decoder entrega blocos AAC completos além da duração
declarada (um trecho de 2,5 s entrega 2,517333 s de amostras). O concat demuxer
posiciona o próximo segmento pela duração declarada; recodificar áudio sem
compensar a sobreposição dos timestamps acumula amostras e desloca os bipes.
Com 20 cortes, a mesma fixture chegava a 237,375 ms.

`concat_copy.py` usa `aresample=async=1:first_pts=0:min_hard_comp=0.001` para
aparar/preencher amostras segundo os timestamps, mantendo vídeo por cópia.
`async=1` não altera velocidade/tom; o limiar de 1 ms corrige as diferenças
menores que um bloco AAC (~21 ms a 48 kHz), ignoradas pelo padrão de 100 ms.
`first_pts=0` trata o atraso inicial. Veja a semântica na
[documentação do resampler FFmpeg](https://ffmpeg.org/ffmpeg-resampler.html#Resampler-Options).
Na fixture medida com FFmpeg 6.1.1 e 7.0.2, o máximo passou a 19,3333 ms tanto
em 5 quanto em 20 cortes. Isso valida este caminho/fixture, sem prometer sincronismo
para qualquer codec, taxa de quadros ou exportação.

---
name: limpar-fala
description: Remove gagueira, cacoete e repetição de vídeo falado em PT-BR, mantendo a fala soando natural. Use quando o pedido for para "limpar", "cortar cacoete/gagueira", "deixar mais direto" ou "tirar os erres" de uma gravação de fala — entrevista, aula, talking-head, vídeo institucional. Não use para montagem de múltiplos materiais, legendagem sem corte, ou conteúdo majoritariamente em outro idioma (o léxico de disfluência é PT-BR; inglês/chinês funcionam nativamente no motor, mas sem o ajuste feito aqui).
---

# Limpar Fala

Você é quem toma a decisão editorial — o motor mede e corta, você decide o
quê. Este documento assume zero contexto além do que está escrito aqui.

## Pré-requisitos

Prepare o motor PT-BR, o sidecar de fala e o FFmpeg pelo [guia de instalação](../../setup/GUIA.md).
Confirme o ambiente com `pnpm decupa doctor --local`. Rode os exemplos de shell
na raiz do repo, com `VIDEO` apontando para a gravação autorizada e
`CLAUDE_PROJECT_DIR` exportado com o caminho absoluto da pasta deste trabalho.
Aponte `DECUPA_ENGINE_PYTHON` para o Python do motor criado pelo setup, conforme o guia.

## O procedimento

### 1. Transcrever

```bash
pnpm decupa condense-prep --input "$VIDEO" --out "$CLAUDE_PROJECT_DIR/transcript.json"
```

### 2. Medir (`condense_index`)

```bash
"$DECUPA_ENGINE_PYTHON" scripts/condense.py index "$VIDEO" "$CLAUDE_PROJECT_DIR/transcript.json"
```

Leia o relatório inteiro, inclusive a legenda de flags e o BUDGET, antes de
escolher quanto cortar. Um `V` pode apontar para algo que foi mostrado na tela;
confira a imagem antes de removê-lo. Uma unidade `x` pode ser só uma interjeição.

### 2b. Triar (passe mecânico; LLM é extra)

O passe mecânico é offline, mas o comando `triage` pode chamar o modelo.
Sem chave ou sem autorização para análise paga, pule o comando e siga ao passo 3.

**Retake: fica o take de depois**, salvo se o de depois for penalizado (ar
morto ou visual ruim). Sem take substituto, a unidade não cai — só vai para
revisão.

Se for usar o modelo, **gere o proxy de triagem**. Não mande o vídeo original:

```bash
ffmpeg -i "$VIDEO" -vf "fps=1,scale=270:480" -c:v libx264 -crf 32 -an "$CLAUDE_PROJECT_DIR/triage-proxy.mp4"
```

```bash
pnpm decupa triage --index "$CLAUDE_PROJECT_DIR/out/speech_index.json" --video "$CLAUDE_PROJECT_DIR/triage-proxy.mp4" --out "$CLAUDE_PROJECT_DIR/out"
```

O envio é de texto e JPEGs, sem áudio. Em `out/triage.md`, leia **as alegações
rejeitadas por não conferirem com o índice**: elas dizem onde o modelo estava
errado, o que é o melhor sinal que existe de que ele pode estar errado em
outro lugar também.

O keep-list que sai daqui é ponto de partida do passo 3, não substituto dele.
A verificação rejeita alegação impossível; ela não certifica alegação correta.
Um pré-rolo grande demais que engula a frase de abertura passa na verificação
e só aparece na leitura da prosa, no passo 5.

### 2c. Índice visual (opcional)

Proxy dedicado a 4 fps (o de triagem, 1 fps, é esparso demais) e sidecar
MediaPipe em `services/vision`:

```bash
ffmpeg -i "$VIDEO" -vf "fps=4,scale=540:960" -c:v libx264 -crf 32 -an "$CLAUDE_PROJECT_DIR/visual-proxy.mp4"
uv run --directory services/vision python visual_index.py \
  --video "$CLAUDE_PROJECT_DIR/visual-proxy.mp4" \
  --index "$CLAUDE_PROJECT_DIR/out/speech_index.json" \
  --fps 4 > "$CLAUDE_PROJECT_DIR/out/visual_index.json"
```

O sinal visual vale por unidade, não como timestamp de corte. Sem take
substituto, mande a unidade para revisão. Se for preciso `inspect`, confirme
a autorização antes de enviar os fotogramas da unidade ambígua.

No app (`decupa limpar`) o estágio `visual` roda sozinho depois do índice; se
o sidecar não estiver instalado, avisa e segue sem visual.

**Desconfie da justificativa, não só do veredicto.** As notas do relatório são
prosa gerada, e o modelo confabula detalhe quando não entende a unidade. Caso
real: sobre "Nossa, hoje o US está puxando muito, né?" (onde "o US" é erro de
transcrição), ele escreveu "comentário sobre o equipamento/microfone" numa
rodada e "pergunta sobre o desempenho do computador" em outra — a
classificação estava certa nas duas, o assunto era invenção nas duas. Uma
justificativa plausível e falsa é pior que nenhuma: ela dá confiança que não
foi ganha.

### 3. Decidir o que fica (você, não o motor)

Monte ou ajuste a lista de unidades a manter (`keep`), como faixas: `u001-u003
u005-u022`. Regras que valem sempre:

- **Nunca termine um clipe numa unidade flagada `!`** sem checar o que vem
  depois — é exatamente onde um corte lê como frase truncada.
- Soft filler (`s`) é candidato, não veredito. Leia a unidade inteira antes
  de decidir se o "tipo"/"né"/"então" ali é cacoete ou conteúdo.
- Se dropar uma unidade, confira se a unidade seguinte abre com `C` ou `A` —
  se abrir, ela provavelmente está se referindo a algo que você acabou de
  cortar.

### 4. Planejar (`condense_plan`)

```bash
"$DECUPA_ENGINE_PYTHON" scripts/condense.py plan "$VIDEO" --keep u001-u003 u005-u022 --drop-fillers hard
```

`--drop-fillers hard` remove só a categoria mecanicamente segura (gagueira e
hesitação), nunca soft filler. Não use `aggressive` sem ter lido cada soft
filler que ele afetaria — `aggressive` corta soft filler marcado como
"standalone" automaticamente, e isso é decisão editorial, não mecânica.

### 5. **Ler `condense_script.md` inteiro, em voz alta ou não, antes de seguir**

Isso não é opcional e não é burocracia. Um corte pode estar limpo em toda
unidade que a tabela de flags mostra e ainda assim ler como frase truncada:
basta a unidade anterior não ter pontuação final para o `condense_plan`
sinalizar `mid_thought_out`. A tabela mostra unidade por unidade; só a prosa
contínua mostra o que sobrou entre elas.

O caso mais caro é o oposto do que a tabela sugere: um bloco onde a pessoa
tropeça e recomeça a mesma frase três, quatro vezes aparece como várias
unidades pequenas com flags inofensivas, e a versão inteira da frase vem
adiante. Ler a prosa é o que revela que o bloco todo sai e o corte cai na
frase completa. Nenhum flag diz isso.

O arquivo fica na pasta deste trabalho, em `out/condense_script.md`.
Se alguma junção não soar como uma pessoa falando, **volte pro passo
3 e ajuste o keep-list** — não segue pro render torcendo pra dar certo.

### 6. Renderizar

```bash
"$DECUPA_ENGINE_PYTHON" scripts/condense.py render "$VIDEO" "$CLAUDE_PROJECT_DIR/corte.mp4"
```

Um encode bem-sucedido só prova que o filtro rodou. Não prova que o corte
soa como gente falando — isso é o próximo passo.

### 7. Verificar (`condense_qc`)

```bash
"$DECUPA_ENGINE_PYTHON" scripts/condense.py qc "$CLAUDE_PROJECT_DIR/corte.mp4"
```

Isso audita o **arquivo renderizado**, não o plano. Gera duas imagens de
evidência (`join_frames.jpg`, `join_waveforms.png`) em
`.video_agent/condense_qc/<stem>/` — `<stem>` é o nome do mp4 sem extensão,
não ao lado do arquivo renderizado. **Abra as duas e olhe** antes de declarar
pronto. `QC PASS` na saída de texto não substitui olhar a
imagem: o relatório classifica o salto visual em cada corte como
subtle/visible/severe, mas só a imagem mostra se aquele "subtle" ainda
incomoda pra este material específico.

O relatório termina pedindo **um veredicto por checkpoint em
`out/condense_verify.md`**. Escreva o arquivo: cada aviso que ele levantou
(flag de continuidade, salto `severe`, `scene_change`) recebe uma linha
dizendo se você aceitou e por quê, ou o que mudou no keep-list por causa
dele. Um aviso aceito conscientemente e um aviso não lido são indistinguíveis
depois — este arquivo é a única coisa que os separa.

Aviso comum e legítimo de aceitar: `answer_without_question` disparado por
uma unidade que termina em "né?" ou "tá?". O detector de pergunta em PT-BR lê
o marcador de fim de frase como interrogação; não havia resposta pra órfãnar.

### 8. Entregar

Mande pro usuário o vídeo renderizado **e** as duas imagens de evidência —
não só o vídeo. A pessoa do outro lado não tem como confiar num "ficou bom"
sem ver o que você viu.

## O que esta skill não faz

Multi-material, montagem, geração de B-roll, legenda, tradução — o motor tem
outras skills próprias pra isso (`video-edit-assembly`,
`video-speech-workflows/talking-head-subtitles`). Esta skill é só o passe de
limpeza de fala.

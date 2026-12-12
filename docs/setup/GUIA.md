# Instalar o Decupa em outro computador

Distribuição com motor incluído, atualizada em 22/09/2026. Em clone Git, registre `git rev-parse HEAD`; no ZIP, consulte `BUNDLE.txt`. Repositório do app: https://github.com/jhowtkd/decupa.
Este guia instala o código existente; não é um instalador nem uma certificação de compatibilidade.
O prompt para entregar ao agente está em [PROMPT-AGENTE.md](PROMPT-AGENTE.md).
O resultado do aceite real por plataforma está na [evidência de 14/09/2026](../superpowers/evidence/2026-09-14-setup-simplificado.md).

## 1. Instalar e abrir: dois comandos

Extraia o ZIP inteiro em uma pasta dedicada (ou use um clone atualizado). Na raiz do Decupa:

```bash
node scripts/setup.mjs
node scripts/start.mjs --project "/caminho/absoluto/Meu Projeto"
```

`node scripts/setup.mjs` prepara tudo uma vez, com etapas nomeadas em PT-BR:

1. Confere os pré-requisitos da tabela abaixo e aponta links oficiais quando falta algo.
2. Instala o pnpm 10.32.1 **local** em `work/setup-tools` (usando o npm que acompanha o Node; nenhuma ferramenta global é alterada) e instala as dependências JS com `pnpm install --frozen-lockfile`.
3. Instala o motor de condense em `work/video-agent-kit-plugin` no commit pinado `d9fe30076c00ce2968d570622dd22ba068337568`, a partir de `scripts/engine/video-agent-kit.bundle`, com `local-engine.patch` (PT-BR e correções locais de render). Não acessa outro repositório GitHub. Nunca usa force/reset/stash: motor existente é preservado (seção 5).
4. Instala Python 3.11/3.12 via uv e cria os três ambientes isolados (seção 4).
5. Testa o motor (`condense.py --help`) e roda o diagnóstico local (`doctor --local`), que dispensa chave de IA.
6. Baixa e carrega os modelos padrão de fala (Whisper small, VAD e alinhamento PT-BR) e visão (MediaPipe). Só declara sucesso se todos carregarem.

`node scripts/start.mjs` abre o Decupa sem configurar PATH:

- `--project <pasta>` abre a montagem multiarquivo (cria ou reabre o projeto na pasta).
- `--input <vídeo>` abre a tela de limpeza e inicia a ingestão local automaticamente (transcrição PT-BR com WhisperX, sem provedor remoto).
- Informe **exatamente uma** das duas fontes; `--port N` é opcional (padrão 7788). O launcher não tem flags pagas de propósito.
- O servidor responde em `http://127.0.0.1:<porta>` e o navegador abre sozinho (apenas URL loopback). O Python do motor é injetado no ambiente pelo launcher.
- **Ctrl+C** encerra: fecha o servidor, mata os subprocessos e libera a porta.

Caminhos absolutos e com espaços funcionam — os scripts não passam por shell.

## 2. O que preparar antes

- ZIP completo do Decupa, incluindo `scripts/engine/`, ou acesso ao repositório `jhowtkd/decupa`. O motor já está incluído; não exige conta/token GitHub para o motor.
- Pasta de instalação e pasta separada para projetos.
- Um vídeo curto de fala PT-BR autorizado para validação local.
- Nenhuma chave é necessária para abrir o editor local. Para provisionar uma máquina de funcionário antes do setup, siga a seção 7; nunca envie a chave no prompt.
- Internet para baixar dependências e modelos. Transcrição local usa CPU por padrão; GPU não é requisito do código atual. Não há mínimo de RAM/disco homologado: medir no computador antes de prometer desempenho.

O agente deve instalar os pré-requisitos ausentes antes de executar o setup, conforme o prompt. Pré-requisitos de sistema — o script confere todos e **não instala nenhum deles** (sem ferramentas globais, sem administrador):

| Ferramenta | Versão/observação | Instalação oficial |
|---|---|---|
| Git | versão recente (aceite conferido com 2.54) | https://git-scm.com/ |
| Node.js **com npm** | versão compatível com `engines.node` no [package.json](../../package.json) | https://nodejs.org/ |
| uv | recente (aceite conferido com 0.11.6) | https://docs.astral.sh/uv/ |
| FFmpeg e ffprobe | com encoders `libx264` e `aac` — o setup confere `ffmpeg -encoders` | https://ffmpeg.org/ |

Não é preciso instalar pnpm global: o setup instala pnpm 10.32.1 dentro do clone. Reaproveite versões compatíveis já instaladas e não substitua outra instalação de Node usada por projetos existentes. O PATH precisa valer também para o processo do agente, não apenas para o seu terminal.

## 3. Modelos instalados durante o setup

O setup baixa e carrega os modelos antes de declarar a instalação concluída, usando os mesmos carregadores do processamento real:

- Fala em CPU: Whisper `small` (~464 MB), detector de fala (VAD) e alinhamento PT-BR (~2,4 GB). Os downloads do HuggingFace reutilizam o cache do usuário e respeitam sua configuração de cache.
- Visão: MediaPipe Face Landmarker e Hand Landmarker (~11 MB) em `services/vision/.models/`.

Aguarde essas etapas: conexão indisponível, download incompleto ou falha ao carregar um modelo fazem o setup terminar com erro. Corrija a causa e repita `node scripts/setup.mjs`; os caches existentes são reutilizados, sem apagar dados.

O primeiro vídeo com os modelos padrão usa esse cache, desde que rode com o mesmo usuário e configuração. Trocar idioma/modelo ou remover o cache pode exigir novos downloads. Transcrição continua local (CPU); downloads de arquivos não são chamadas a um provedor de IA. A configuração do provedor (arquivo `~/.decupa/credentials` ou o formulário, se o ambiente não tiver chave) é obrigatória antes de análise paga, mesmo que a transcrição em si rode localmente.

Registre o tempo de instalação dos modelos separado do processamento do vídeo. As medições anteriores de setup (44 s/4 s) e ingestão (158 s para vídeo de 107 s) ocorreram antes desta etapa obrigatória e não estimam uma instalação fria atual. Carregar os modelos comprova sua disponibilidade, mas o teste com vídeo continua necessário para validar transcrição e render.

## 4. Onde fica cada coisa

| Caminho | Conteúdo |
|---|---|
| `work/setup-tools/` | pnpm 10.32.1 local (o pnpm global não é tocado) |
| `node_modules/` | dependências JS da workspace |
| `work/video-agent-kit-plugin/` | motor de condense pinado + patch PT-BR |
| `work/engine-venv/` | Python 3.11 do motor (`requirements.txt` do motor + `scenedetect --no-deps`) |
| `services/speech/.venv/` | sidecar de fala — Python 3.11, WhisperX |
| `services/vision/.venv/` e `services/vision/.models/` | sidecar de visão — Python 3.12, MediaPipe e modelos |
| pasta passada em `--project` | projeto de montagem (mantenha fora da pasta do código) |
| `.decupa-<nome>/` ao lado do vídeo | derivados da limpeza (transcrição, índice, plano, render) |

`work/`, `.venv` e derivados são ignorados pelo Git. O `--no-deps` do scenedetect segue a orientação do `requirements.txt` do motor para evitar duas distribuições conflitantes de OpenCV. Não copie `node_modules`, `.venv`, a pasta `work` ou credenciais de outro computador: instale para o sistema e a arquitetura de destino.

Para chamar o CLI diretamente sem o launcher (`pnpm decupa ...`), aponte `DECUPA_ENGINE_PYTHON` para `work/engine-venv/bin/python` (`work\engine-venv\Scripts\python.exe` no Windows) — é exatamente o que o `start.mjs` faz.

## 5. Instalação falhou no meio: retomada e proteção do motor

- O setup é retomável: **repita `node scripts/setup.mjs`**. Ele inspeciona o estado existente, continua de onde parou e não faz reset forçado de nada.
- Motor existente em `work/video-agent-kit-plugin` nunca é sobrescrito. Se só estiver modificado, o setup avisa e **continua** (Python, modelos, credencial). Se estiver em outra revisão, use `node scripts/setup.mjs --keep-engine` para preservar e seguir; clone inválido ainda aborta. Restaurar o motor continua sendo decisão sua.
- Se `work/engine-venv` existir sem um Python válido, o setup falha informando o caminho e pedindo para remover a pasta manualmente — ele não apaga nada automaticamente.
- Porta ocupada: escolha outra com `--port`, sem encerrar processos desconhecidos.
- `bash scripts/setup-engine.sh` continua existindo, mas apenas delega para `node scripts/setup.mjs --engine-only` (mesma instalação segura, sem lógica Git duplicada).

## 6. Situação por plataforma

Para o servidor Linux/VPS e a certificação atual do CI, consulte a
[política de plataformas suportadas](../plataformas-suportadas.md). A tabela
abaixo preserva o aceite histórico do setup local. A verificação automática (CI)
é só Linux, Ubuntu 24.04 em runner do GitHub; macOS e Windows não têm job de CI desde
03/11/2026, e Windows nativo não é suportado.

| Sistema | Situação nesta referência |
|---|---|
| macOS arm64 | Aceite real em 14/09/2026 (commit `5c9bd89`): **aprovados** setup novo (44 s com caches quentes) e repetido (4 s, idempotente), proteção do motor com recusa WIP, caminhos com espaços, servidor de montagem (GET 200, SIGINT/Ctrl+C com porta fechada, porta ocupada com erro claro, reabertura), fala local PT-BR (ingestão de vídeo de 107 s em 158 s, sem chamada remota) e MP4 baseline do `assembly-proof`. Pendências: a asserção do `assembly-proof` em 29,97 fps falha por 1 frame (achado preexistente, código não mudado nesta branch) e a suíte completa/CI remota não rodaram no clone de aceite. Na 1ª rodada (`029bd6e`) o setup falhava ao localizar o npm do Node Homebrew — corrigido em `5c9bd89`. Detalhes na [evidência](../superpowers/evidence/2026-09-14-setup-simplificado.md). |
| Windows x64 nativo | Código portátil nesta referência (abertura de navegador, Python do motor e encerramento de árvore por plataforma em `apps/cli/src/runtime.ts`; suíte sem `say`). **Não suportado**: sem aceite em máquina Windows real, embora testes e typecheck tenham passado na [CI Windows/macOS](https://github.com/jhowtkd/decupa/actions/runs/34837104426) antes da adição do preparo de modelos. Essa matriz saiu do CI em 03/11/2026. |
| Windows com WSL2/Linux | Possível caminho de avaliação, ainda sem validação deste produto. Não misture Python/Node do Windows com ambientes Linux nem copie `.venv` entre eles; no DaVinci/Resolve do Windows, religue a mídia se o OTIO conter caminhos Linux. [Instalação oficial do WSL](https://learn.microsoft.com/en-us/windows/wsl/install). |

Se encontrar um bloqueio de plataforma, registre o erro concreto e peça a decisão necessária antes de instalar WSL, reiniciar ou portar código. Não crie executáveis falsos `open`/`say` para ocultar falhas.

## 7. Provedor: chave da empresa no ambiente (funcionários)

O Decupa usa **OpenAI** para análise de texto, imagem e Montagem e **Jev (TypeSafe)** para decisões de edição. O isolamento de voz pela **ElevenLabs** é opcional e fica desligado até você autorizar ([Voz isolada](#voz-isolada-elevenlabs)).

Não cole a chave no chat, no Git, nem no prompt de um agente. Ela entra só no ambiente da máquina.

Antes de `node scripts/setup.mjs` (ou da primeira abertura), defina no perfil do usuário ou no MDM:

No zsh interativo o `#` não inicia comentário: não cole explicações na mesma linha do `export`.

```bash
export DECUPA_COMPANY_OPENAI_API_KEY='cole-a-chave-da-openai-aqui'
export TYPESAFE_API_KEY='cole-a-chave-do-jev-aqui'
export DECUPA_TYPESAFE=1
```

`DECUPA_COMPANY_OPENAI_API_KEY` provisiona a chave da OpenAI somente na primeira configuração. `OPENAI_API_KEY` vale em memória no processo, tem prioridade sobre a chave salva e nunca é copiada para o arquivo. `TYPESAFE_API_KEY` provisiona o Jev; `DECUPA_TYPESAFE=1` registra o consentimento para ativá-lo. Uma chave do Jev sozinha não o liga: é necessário `DECUPA_TYPESAFE=1` ou `typesafe:true` salvo. O modo em `decision.json` continua valendo, inclusive `off`.

O setup e a primeira abertura gravam `~/.decupa/credentials` com permissão só daquele usuário (`0600` no macOS/Linux; ACL no Windows) e **pulam o formulário**. A chave existente não é sobrescrita; o provisionamento pode completar o Jev ausente, mas não acrescenta a OpenAI em arquivo que já a tenha. Depois da primeira configuração, salve pela tela. A chave não aparece nas respostas HTTP.

Sem essas variáveis, a primeira abertura libera o uso local e a tela de Configurações indica a pendência. A chave da OpenAI é exigida apenas nas ações de IA (triagem com IA na Limpeza, propostas de IA na Montagem — 428 claro); a credencial vale para os próximos projetos.

**Arquivo de credenciais antigo.** Um `credentials` que ainda traga `preset`, `apiKey`, `baseUrl` ou `model` de outro provedor não impede o app de abrir: a chave antiga é ignorada e **nunca é enviada à OpenAI**. A tela e o doctor avisam “As credenciais antigas (outro provedor) não são mais usadas. Informe a chave da OpenAI”, e a análise responde pedindo `OPENAI_API_KEY`. Esses campos somem do arquivo na próxima gravação pela tela; as chaves da OpenAI e do Jev gravadas continuam.

Salvar valida os campos, sem chamada remota: não comprova validade da chave nem saldo. A autorização de processamento pago permanece nos controles de cada fluxo. A análise de imagem extrai localmente frames JPEG e os envia pelo `image_url`; ações mais curtas que um segundo podem ficar incertas ou indisponíveis.

Ordem de precedência da chave da OpenAI: ambiente > usuário (tela) > projeto (o projeto só vale se o usuário não tem chave). Jev: ambiente > usuário (tela) > projeto. Na Limpeza, a configuração do projeto é a do diretório em que o app foi iniciado (`process.cwd()`), inclusive `decision.json`; os arquivos da sessão continuam na pasta de trabalho. Configurar pela tela não reescreve o arquivo do projeto. Credenciais dentro de um projeto recebido não autorizam cobrança na sua conta nem escolhem o destino do envio: o destino é sempre o endpoint oficial da OpenAI.

Alternativa: `.decupa/credentials` na pasta do projeto, com JSON contendo `openaiApiKey` e, opcionalmente, `typesafeApiKey`, `typesafe` e `assemblyTextProvider`. Use `writeCredentials` do código existente ou o MCP (`configure_provider` com `openaiApiKey` e, se quiser, `typesafeApiKey`) após validar sua conexão; não coloque o segredo na conversa, em linha de comando, log ou Git. No macOS/Linux, o gravador usa permissão `0600`. Windows exige conferir as permissões locais, sem assumir equivalência de ACL.

Em montagem, use a pasta passada em `--project`. Na Limpeza, `credentials` e `decision.json` do projeto são lidos do diretório em que o app foi aberto (cwd). Configurações antigas no workDir precisam ser colocadas no cwd: essa pasta guarda os artefatos da sessão, não a configuração. `configure_provider` precisa receber `projectDir` explicitamente e substitui o conteúdo salvo: não o use com campos incompletos para atualizar uma chave existente.

**Limite do doctor:** ele resolve ambiente, credencial do usuário e do diretório atual e informa a origem efetiva da chave da OpenAI, do Jev, do texto da Montagem e da voz isolada. Não testa validade, saldo nem a API. `doctor --local` dispensa a chave e prova só a prontidão local (imports de fala/visão nos venvs dos sidecars e Python do motor). Não executar chamada paga para validar instalação sem autorização específica.

### Configurações: OpenAI, Jev e ElevenLabs

Abra **Configurações** pela engrenagem no topo da Montagem, da Limpeza ou dos Templates (`/settings`). A tela tem três seções: **OpenAI** (`/settings#openai`), **Jev** (`/settings#jev`) e **ElevenLabs** (`/settings#elevenlabs`). `/settings` abre direto com 200 sem chave, e `GET /provider/keys` responde 200 com `openai.configured: false`. Fluxo sem-chave: abertura imediata, ingestão e transcrição local PT-BR com WhisperX sem custo e sem chave, navegação de projetos e edição/corte local liberados; a chave da OpenAI é exigida apenas ao acionar a triagem com IA na Limpeza ou as propostas de IA na Montagem (428 claro, sem travar o uso local). A prévia é MP4 de aprovação (crf20/8M, sem loudnorm) — não é master final. Cada seção salva seus próprios campos; os campos de chave ficam sempre vazios. Deixe-os em branco para conservar a chave salva ou use **Remover chave** para apagar somente a chave local daquela seção. As chaves novas são aparadas nas pontas; o conteúdo aceita 20–400 caracteres, sem espaços ou quebras de linha internos. Não há campo de provedor, modelo ou endpoint: a API recusa (400) `preset`, `baseUrl`, `model` e as seções antigas `text` e `visual`.

**Testar chave** na OpenAI só consulta `GET /v1/models/gpt-6-luna` e `GET /v1/models/gpt-6.1-sol`, sem geração, conteúdo do projeto ou escrita em disco. Usa a chave digitada, ou a efetiva, com a origem exibida, timeout de 10 segundos e sem retentativas. Confirma acesso aos modelos; não comprova saldo ou sucesso de uma análise. No Jev o botão fica desabilitado porque não há garantia explícita de custo zero para a consulta. Não há teste por geração.

**Modelos por etapa.** Análise de texto da Limpeza (triagem de estrutura, densidade e `inspect`), análise de imagem (fotogramas da Montagem, referências de templates) e texto da Montagem: `gpt-6-luna`, com `reasoning_effort:none` e `store:false`. A triagem da Limpeza envia o texto e até 60 fotogramas JPEG reduzidos (1 a cada 5 s), nunca o vídeo inteiro. O uso é cobrado na conta da OpenAI. A transcrição (ASR) é local. O Jev segue a chave dele.

Para usar **GPT-6.1 Sol, raciocínio médio** no texto da Montagem, escolha OpenAI em **Texto da Montagem** (`/settings#openai`) ou defina `DECUPA_ASSEMBLY_TEXT_PROVIDER=openai`. A opção fica **desligada por padrão** e usa a mesma chave. Envia à OpenAI o texto das falas e o plano para propostas de cenas, ajustes de fala e análise de modelos/receitas, com `reasoning_effort:medium`, `store:false` e cobrança na conta OpenAI. A triagem da Limpeza continua no Luna. Só o ambiente ou a escolha do usuário pela tela podem ligar o Sol: `assemblyTextProvider:"openai"` vindo do projeto é ignorado, enquanto `"text"` é aceito. O ambiente vence a tela. Escolher o Sol sem nenhuma chave é recusado (400); remover a chave conserva a escolha e a tarefa falha pedindo a chave, sem cair em outro serviço. Um valor desconhecido na variável impede a subida. Salvar pela tela vale na próxima operação; a atual conserva seu transporte e cache. Os caches de análise gravados por versões anteriores (outro provedor/modelo) não são reaproveitados: a primeira análise depois da atualização refaz.

O **Jev (TypeSafe)** decide cortes de take inteiro, escolhe apoio visual, participa da triagem da Limpeza e dá notas aos cacoetes ambíguos. Seu uso é cobrado na conta da TypeSafe. Salvar sua seção na tela o habilita (`typesafe:true`); na primeira abertura, esse campo só é gravado quando há chave. Uma chave somente no ambiente ou num arquivo antigo sem esse campo fica desligada, com aviso “ative o Jev”. Marcar “Não usar o Jev” grava `typesafe:false`, elimina o aviso e **cancela as notas de cacoete em voo**, descartando resposta tardia. Remover a chave do Jev também o desliga. Propostas/triagens já iniciadas mantêm seu snapshot. `TYPESAFE_API_KEY` e `DECUPA_TYPESAFE` no ambiente têm prioridade; só o valor literal `1` ativa a flag, valores como `true` deixam o Jev desligado. O `decision.json` do projeto continua controlando o modo `off`/`observe`/`hybrid`. A troca da chave pela tela vale na próxima preparação, proposta, triagem ou conjunto de notas.

Quando faltam as duas chaves, a Montagem e a Limpeza mostram um único banner “Chaves de IA pendentes: OpenAI, Jev →”. Escolher desligar o Jev não gera aviso. `pnpm decupa doctor` informa configuração e origem sem rede. Salvar não chama os provedores, nem comprova validade ou saldo; os controles de autorização de processamento continuam necessários.

### Voz isolada (ElevenLabs)

Opcional e desligada por padrão. Serve para os cortes ficarem mais certos em áudio com ruído, música ou ambiente: o Decupa pede à ElevenLabs uma versão só com a voz e usa essa versão **apenas como referência** para decidir onde a fala termina e onde há pausa. A voz isolada nunca vira saída: a transcrição, a prévia, o render, o pacote e a entrega continuam com o áudio original.

**Como ligar.** Em **Configurações → ElevenLabs** (`/settings#elevenlabs`), cole a chave da ElevenLabs e marque **Autorizo enviar o áudio à ElevenLabs para isolar a voz**. Ter a chave não liga nada: sem a autorização marcada, nenhum áudio sai do computador. No servidor ou no MDM, o equivalente é definir as duas variáveis no ambiente:

```bash
export ELEVENLABS_API_KEY='cole-a-chave-da-elevenlabs-aqui'
export DECUPA_VOICE_ISOLATION=1
```

`ELEVENLABS_API_KEY` vale em memória, tem prioridade sobre a chave salva e nunca é copiada para o arquivo. `DECUPA_VOICE_ISOLATION=1` autoriza o envio; qualquer outro valor nega, mesmo com a autorização salva. Vazia ou só com espaços conta como ausente, igual a `DECUPA_TYPESAFE`, e aí vale o que está salvo nas Configurações. A chave salva pela tela fica em `~/.decupa/credentials`, com a mesma permissão das outras, e não aparece em resposta HTTP, log ou artefato. Um projeto recebido não consegue ligar o envio: a autorização vale só quando vem do ambiente ou das suas Configurações (o projeto pode apenas desligar). **Remover chave** também desmarca a autorização. Na instalação com Docker, configure pela tela: a chave fica no volume `decupa-config`, fora da imagem.

**O que sai do computador.** Com a autorização ligada, a transcrição de cada mídia nova com áudio extrai a trilha em WAV mono de 16 kHz e a envia inteira para `https://api.elevenlabs.io/v1/audio-isolation`. É o áudio completo da mídia, não um trecho, e nenhuma imagem. A ElevenLabs guarda os dados conforme a política de privacidade dela; o Voice Isolator não está entre os produtos que aceitam o Zero Retention Mode. Não ligue para material que não pode sair da empresa.

**Cobrança.** O uso é cobrado na conta da ElevenLabs dona da chave: a documentação informa 1.000 créditos (lá chamados de *characters*) por minuto de áudio. Um vídeo de 10 minutos consome 10.000 créditos. Cada mídia é paga uma vez: a voz isolada fica guardada pelo conteúdo do áudio em `~/.decupa/voice-reference` por 30 dias sem uso, e a Limpeza e a Montagem compartilham essa cópia. Reabrir, reprocessar, renomear ou copiar a mesma mídia não chama a ElevenLabs de novo. Depois de uma falha do provedor o Decupa não insiste sozinho: a análise termina pelo áudio original e só uma nova análise daquela mídia tenta outra vez.

**Limites.** A ElevenLabs aceita até 1 hora e 500 MB por arquivo. O Decupa envia a mídia inteira numa chamada só, sem dividir, para as partes não desalinharem. Acima de 1 hora, nada é enviado e os cortes seguem pelo áudio original.

**Quando a voz isolada não é usada.** Sem chave ou autorização, se a ElevenLabs falhar, se o arquivo exceder os limites ou se não for possível confirmar o alinhamento, os cortes usam o áudio original. Isso também vale se a ElevenLabs devolver um trecho mudo que tem som no original: o Decupa não presume que o som era só ruído. Depois de transcrever, o Decupa também descarta a referência se uma pausa dela cobrir uma palavra inteira reconhecida no original. Se o tempo da palavra for apenas estimado e o mesmo intervalo também estiver silencioso no original, a referência é mantida. A Limpeza mostra o motivo abaixo do nome da fonte; na Montagem, passe o mouse sobre “sem voz isolada” no material. O Decupa nunca desloca os cortes para compensar uma referência desalinhada.

**Mídia analisada antes.** Uma sessão da Limpeza já transcrita mantém os cortes que tem. Na Montagem, a análise guardada antes de ligar a voz isolada é refeita na próxima vez que aquela mídia for preparada, o que transcreve de novo e consome os créditos dela. Desligar a autorização não refaz nada.

`pnpm decupa doctor` mostra "voz isolada (ElevenLabs)" com "sem chave", "chave presente, envio não autorizado" ou "envio autorizado" e a origem, sem rede e sem exibir a chave. Salvar a seção não chama a ElevenLabs e não comprova chave nem saldo.

## 8. MCP: opcional e com bloqueio conhecido

O código oferece `doctor`, `configure_provider`, `start`, `status` e `stop`. Porém, nesta referência o transporte usa cabeçalhos `Content-Length`; o [MCP stdio padrão exige mensagens delimitadas por nova linha](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports). Portanto, não prometa que copiar `mcp.json.example` conecta Codex/Cursor/Claude.

Até corrigir e testar o transporte, use o terminal do agente. Se avaliar um host compatível, exija handshake e listagem de ferramentas reais. Use Node com caminho absoluto e argumento absoluto `apps/cli/src/index.ts mcp`, evitando banners do pnpm no stdout; configure cwd e `DECUPA_ENGINE_PYTHON` conforme o formato do host. Preserve as outras entradas MCP. Não crie um adaptador nem altere o protocolo como parte deste guia.

## 9. Aceite por computador

1. Registre sistema, arquitetura, commit e versões (Node/uv/FFmpeg/Python). Execute `node scripts/setup.mjs` — aguarde `doctor --local` e o carregamento dos modelos de fala/visão; explique cada erro.
2. Abra uma montagem vazia: `node scripts/start.mjs --project "<pasta nova>"`. Confira resposta HTTP (GET `/` e `/project` na montagem), interface visível, encerre com Ctrl+C, verifique a porta fechada e reabra o projeto.
3. Com um vídeo curto autorizado, teste transcrição PT-BR local (`--input`), timestamps dentro da duração medida da mídia, prévia e exportação MP4. Registre downloads e duração; uma tela aberta não comprova esse fluxo.
4. Prova sintética de render/OTIO: `node --experimental-strip-types scripts/assembly-proof.ts` com `DECUPA_ENGINE_PYTHON=<clone>/work/engine-venv/bin/python`; confira o MP4 com ffprobe (streams e decodificação sem erro).
5. Se DaVinci fizer parte da entrega, importe OTIO manualmente em projeto de teste e confira mídia online, FPS, duração e cortes. Mídia precisa continuar acessível nos caminhos exportados. Não execute `davinci-proof.py` automaticamente: ele pode carregar e excluir um projeto existente chamado `Decupa-QA-Proof`.
6. Rode os [checks com o pnpm local](#pnpm-local) sem chaves reais de provedores. A suíte básica é portátil (fixtures gerados pelo FFmpeg/lavfi, sem `say`); o gold do motor se pula sozinho quando o motor não está clonado. O CI (só Linux) roda remotamente após push autorizado; resultado local não é CI aprovado.

O doctor não comprova downloads de modelos, render nem importação no Resolve.

### pnpm local

Depois que o setup instalar o pnpm e as dependências JS, rode na raiz do clone. Alguns testes chamam `pnpm` por nome: a primeira linha disponibiliza o binário local só neste terminal. No PowerShell, use `$env:Path = "$PWD\work\setup-tools\node_modules\.bin;$env:Path"` no lugar do `export`; os dois comandos Node são os mesmos.

```bash
export PATH="$PWD/work/setup-tools/node_modules/.bin:$PATH"
node work/setup-tools/node_modules/pnpm/bin/pnpm.cjs typecheck
node work/setup-tools/node_modules/pnpm/bin/pnpm.cjs test
```

## 10. Uso e manutenção

- Deixe projetos/mídias fora da pasta do código. Não mova os originais após montar sem tratar os vínculos.
- A ICE-3 poda derivados antigos após render: mantém três revisões recentes, além das protegidas/exportadas. Histórico local não substitui backup.
- Para atualizar um clone limpo: confira `git status`, depois `git pull --ff-only`, repita `node scripts/setup.mjs` e refaça o diagnóstico. Pare em divergência ou WIP; não faça reset/clean.
- Guarde um relatório sem segredos por máquina: o que funciona, o que falta e os comandos de abertura/encerramento com caminhos reais.

# Prompt para configurar o Decupa neste computador

Copie o bloco abaixo para o agente que tem acesso ao terminal da máquina de destino. Campos não preenchidos devem ser descobertos ou resolvidos com o usuário apenas quando necessários.

```text
Configure o Decupa neste computador e valide o que realmente funcionar. Execute a instalação; não entregue apenas um plano.

Origem preferida: ZIP completo fornecido, extraído em pasta dedicada. Alternativa: https://github.com/jhowtkd/decupa.git.
Use o motor incluído no clone. Não procure outro repositório, token ou mirror para ele. Não copie venvs/node_modules do Mac.
Guia: docs/setup/GUIA.md. Se ele ainda não estiver no clone, use a cópia anexada. Leia o código atual quando houver divergência.
Pasta de instalação: descobrir ou propor uma pasta dedicada no perfil do usuário.
Pasta dos projetos: separada do código, no perfil do usuário.
Destinos previstos: macOS e Windows. Detectar sistema e arquitetura desta máquina; seguir a seção "Situação por plataforma" do guia.
Agente/host de integração: detectar nesta sessão.
Provedores: siga a seção de Configurações em docs/setup/GUIA.md. Não é preciso cadastrar uma chave para abrir o editor e validar o fluxo local. Nunca solicite a chave no chat.
Vídeo curto de fala PT-BR para teste: solicitar o caminho se não foi indicado. Não selecionar arquivos privados por conta própria.

Autorização: instalar os pré-requisitos ausentes de fontes oficiais, executar o setup e o launcher do guia, baixar e carregar os modelos locais, criar uma pasta de teste nova e realizar verificações locais. Não substitua ferramentas globais em uso. Solicite intervenção apenas para senha administrativa, autenticação, decisão de plataforma, reinício ou outro bloqueio real. Não solicite permissão novamente para passos rotineiros já autorizados.

Operações pagas têm autorização separada: não criar contas, não contratar serviços, não executar chamadas pagas, não usar flags --allow-paid-model/--allow-paid-visual e não fazer chamadas pagas para testar a chave. Instalação e validação local (transcrição WhisperX, provas sintéticas) não usam provedor remoto. Segredos devem ser inseridos por meio local seguro (env, MDM, formulário do app), nunca no chat ou em logs.

Não alterar código do produto, schemas ou transporte MCP; não adicionar dependências ao repositório; não fazer commit/push; não descartar alterações nem sobrescrever configurações existentes; não modificar nada dentro de work/video-agent-kit-plugin (motor) — se o setup recusar por motor existente modificado, preserve e reporte; não abrir portas para a rede; não modificar projetos existentes no DaVinci.

Procedimento:

1. Inspecione sistema, arquitetura, espaço, ferramentas e diretórios existentes. Se houver clone, confira remoto/branch/status e registre o commit instalado (git rev-parse HEAD). Preserve WIP. Se recebeu o ZIP, use a pasta extraída e registre BUNDLE.txt (não exige .git do app). Clone somente se necessário, em pasta dedicada; caminhos com espaços devem funcionar.

2. Confira os pré-requisitos de docs/setup/GUIA.md no PATH do processo real do agente. Compare node --version com engines.node no package.json deste clone. Instale somente o que faltar, de fontes oficiais; o setup não instala ferramentas globais nem exige administrador.

3. Execute node scripts/setup.mjs na raiz do clone e registre a duração de cada etapa. Aguarde o carregamento de todos os modelos locais: não adie downloads para o primeiro vídeo. Em falha de pré-requisito ou rede, corrija a causa e retome. Se o motor existente foi modificado ou está em outra revisão, não force: reporte a mensagem exata e peça a decisão. Se a falha for do produto, registre erro, versão e caminho do executável; não altere o código para contornar.

4. Abra a montagem numa pasta nova ou a limpeza com o vídeo autorizado, usando a seção 1 do guia. Sem chave, marque a análise paga como não testada; não cadastre uma fictícia. Confira a URL loopback, resposta HTTP e interface visível. Encerre com Ctrl+C, confirme a liberação da porta, reabra para o usuário e registre o comando usado. Se a porta estiver ocupada, escolha outra sem matar processos desconhecidos.

5. Valide fala local com o vídeo PT-BR autorizado, sem provedor remoto: transcrição não vazia, timestamps dentro da duração medida da mídia, prévia e MP4 conferidos com ffprobe. Registre o tempo de processamento separado da instalação dos modelos. Rode também a prova sintética da seção 9 do guia com o Python do motor deste clone. Não execute a prova do DaVinci automaticamente: ela pode carregar/excluir o projeto Decupa-QA-Proof preexistente.

6. O diagnóstico local não atesta o download dos modelos, render ou acesso remoto. Para consultar a origem das credenciais, use o doctor completo do guia, sem imprimir o valor. Siga docs/setup/GUIA.md#pnpm-local para executar typecheck e test sem chaves reais. Diferencie testes pulados de aprovados.

7. Integre MCP somente quando solicitado. Siga a seção 8 do guia e só registre sucesso após handshake e listagem de ferramentas reais no host; senão, use o terminal e registre MCP bloqueado. Não implemente adaptadores fora do escopo.

8. Windows: o código desta referência é portátil (runtime por plataforma), mas Windows nativo não está homologado sem aceite real. Execute o mesmo fluxo, registre cada resultado concreto (incluindo comportamento de Ctrl+C/encerramento de árvore no console real) e não declare instalação operacional sem exercitar o fluxo local completo. Não crie executáveis falsos open/say para ocultar falhas; se houver bloqueio, apresente o erro concreto e peça a decisão.

9. Registre o comando real de abrir/encerrar e confira-o num terminal novo do agente; não adicione serviço de boot. Informe o local dos projetos e a política de retenção dos derivados. Histórico local não substitui backup.

Entregue um relatório curto por máquina com sistema, arquitetura, commit, versões (Node/npm/uv/FFmpeg/Python), caminhos, durações medidas por etapa e os comandos de abrir/encerrar. Separe: pré-requisitos; setup novo; setup repetido/retomada; proteção do motor; interface e HTTP; Ctrl+C e porta; instalação e carregamento dos modelos; transcrição local; render/MP4 e assembly-proof; typecheck/testes; MCP; análise paga (não autorizada por padrão); DaVinci (aceite separado). Marque cada etapa como passou, falhou (com erro exato) ou não testada (com motivo). Não use "setup concluído" se o fluxo local obrigatório não foi exercitado. Se houver bloqueio, conclua o restante autorizado e informe exatamente o que falta.
```

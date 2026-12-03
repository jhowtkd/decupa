# Decupa para DaVinci Resolve no Windows

O alvo inicial é **Windows 11 x64 com DaVinci Resolve Studio 21.2**. O pacote
instala a janela de cortes do Decupa em **Workspace → Scripts → Decupa**.
É o mesmo fluxo Lua do macOS, não um plugin Electron em Workflow Integrations.
O servidor e a entrega nativa OTIO/DRP do Studio não fazem parte do pacote.

## Instalar, atualizar e remover

1. No GitHub, abra **Actions → resolve-windows**, selecione uma execução verde
   da revisão desejada e baixe **decupa-resolve-windows-x64** em **Artifacts**.
   Compare o SHA-256 do executável com o resumo da execução. O `.exe` é um
   artefato de CI **sem assinatura Authenticode**, não um release. Se o
   Windows ou a organização bloquear a execução, não altere a política de
   segurança: use uma distribuição assinada e aprovada quando estiver disponível.
2. Feche o Resolve, extraia o ZIP e execute `Decupa-Resolve-Windows-x64.exe`
   com o mesmo usuário que usa o Resolve. Não precisa de conta administrativa,
   Python global, terminal ou configuração de scripts externos no Resolve. O FFmpeg
   é opcional: sem `ffmpeg` e `ffprobe` instalados e disponíveis no PATH, o
   Decupa envia o original e não gera miniaturas locais.
3. Deixe **Iniciar o Decupa** marcado. Na primeira abertura, conecte a janela
   ao seu servidor Decupa pelo endereço HTTPS. Abra um projeto no Resolve,
   selecione as mídias no Media Pool e escolha **Workspace → Scripts → Decupa**.
   A janela usa o navegador padrão; os cortes criam uma nova timeline sem
   salvar o projeto. Se o helper estiver fechado, abra **Decupa para Resolve**
   pelo menu Iniciar e tente novamente.
4. Para atualizar ou reinstalar, feche o Resolve e rode o novo `.exe`. O
   instalador encerra a versão anterior do helper e usa os mesmos caminhos.
   Para remover, feche o Resolve e remova **Decupa para DaVinci Resolve** em
   **Configurações → Aplicativos → Aplicativos instalados**. Projetos, mídia,
   scripts alheios e a conta não são apagados. Os dados da conta (com a senha
   protegida pelo Windows) e o log ficam em `%LOCALAPPDATA%\Decupa Resolve`.

## Enviar feedback

No macOS ou Windows, com a janela conectada ao servidor, clique em **Enviar
feedback** ou na bandeira ao lado de uma fala para apontar o trecho. Escolha o
tipo e descreva o que esperava e o que aconteceu. Se o envio falhar, mantenha
a janela aberta: o texto fica no formulário para você tentar de novo.

No servidor, abra **Projetos → Feedback** para ler, marcar como tratado ou
baixar o relato em JSON. O Decupa anexa contexto técnico quando está disponível,
mas não envia o arquivo de mídia nem a senha. Não cole segredos no relato.

## Cobertura e limites

| Ambiente | O que sabemos |
| --- | --- |
| Windows 11 x64 / Studio 21.2 | Alvo de homologação. As [notas oficiais do Studio 21.2](https://forum.blackmagicdesign.com/viewtopic.php?f=21&t=241429) recomendam Windows 11. Não houve teste em Resolve real no Windows. |
| Runner GitHub `windows-2025` x64 | Windows Server 2025, não Windows 11. O fluxo nativo de instalação executa a ponte em LuaJIT com um Resolve simulado e mídia de teste. |
| Resolve Free | Fora do suporte inicial no Windows. A Blackmagic restringiu o [scripting avançado a partir do 21.1](https://forum.blackmagicdesign.com/viewtopic.php?f=12&t=239905); há [relato no Windows 21.1.2 de ausência de loadfile](https://github.com/tmoroney/auto-subs/issues/1037), função que a ponte precisa para receber os cortes. Outras versões Free e Studio não foram homologadas. |
| macOS | Instalação por `--instalar` e LaunchAgent existentes. O CI Linux continua executando a suíte compartilhada. Não havia job macOS em `main`. |

O [README de scripting distribuído pela Blackmagic](https://forum.blackmagicdesign.com/viewtopic.php?f=21&t=140299)
descreve a descoberta de scripts em Utility. O [caminho por usuário no Windows](https://forum.blackmagicdesign.com/viewtopic.php?f=21&t=175315)
é `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility`.
O instalador procura o Resolve no local padrão ou no App Paths do Windows; não
deduz edição ou compatibilidade pela presença do executável. O Lua verifica
se a API e as funções da ponte existem antes de abrir a janela. Se o perfil usa
caracteres que a página de código do Windows não representa e não há alias
curto, o instalador explica a limitação no log e não registra um script quebrado.
Windows 10, ARM64 e o servidor Decupa nativo no Windows não são alvos.

### Checklist de homologação

Em uma máquina de teste Windows 11 x64 com Studio 21.2 e um instalador
permitido pela política da máquina:

1. Instale com um usuário padrão e confira o menu do Resolve depois de
   reabri-lo. Use um perfil e uma pasta de mídia com espaços e acentos.
2. Com um projeto e mídia sintéticos, conecte à instância de teste, obtenha
   cortes e aplique. Confira a nova timeline e a duração dos cortes, e que
   as timelines anteriores não mudaram. Reabra com material homônimo de
   conteúdo diferente e confirme que aqueles cortes não são retomados.
3. Atualize, confirme que o item continua único e a conta foi preservada.
   Remova o pacote e confirme que o item some depois de reabrir o Resolve,
   sem afetar mídia, projetos ou scripts de outro fornecedor.

### Compilar a partir do repositório

No Windows x64, com PowerShell 7 e Inno Setup 7.1.1 (a versão e o SHA-256
do compilador estão no [workflow](../.github/workflows/resolve-windows.yml)):

    ./scripts/resolve-windows/build.ps1 -Compiler 'C:\caminho\ISCC.exe'

O script verifica o SHA-256 do Python embutido e gera o executável em
`dist/resolve-windows/`. Não usa certificados e não publica nada.

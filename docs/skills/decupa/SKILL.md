---
name: decupa
description: Liga o editor Decupa (limpeza de fala ou montagem multiarquivo) e devolve a URL local. Use quando a pessoa pedir para abrir o Decupa, começar uma edição, ligar a montagem ou a tela de limpeza. Não use para decidir cortes no chat — a edição acontece na web.
---

# Decupa — arranque pelo agente

Você só liga o app e mostra a URL. Preparação e edição ficam no navegador.

## Se o MCP não estiver configurado

Para abrir uma montagem vazia com as dependências JS já instaladas, rode na raiz do clone (troque `../projeto-decupa` pela pasta do projeto):

```bash
node --experimental-strip-types apps/cli/src/index.ts montar --project ../projeto-decupa --port 0
```

O editor básico abre sem os ambientes Python. Para transcrever ou renderizar, siga a [instalação completa e o launcher](../../setup/GUIA.md#1-instalar-e-abrir-dois-comandos). Entregue a URL local mostrada pelo CLI, mesmo que o navegador não abra. Se a pessoa quiser integrar o MCP, use o [exemplo de registro](mcp.json.example) e confira a [compatibilidade com o host](../../setup/GUIA.md#8-mcp-opcional-e-com-bloqueio-conhecido).

## Com o MCP

1. Rode `doctor`. Se faltar um requisito local, mostre o `fix` e pare. A ausência de credencial remota, por si só, não impede abrir o editor.
2. Se a pessoa quiser triagem/proposta e faltar a chave, use `configure_provider` por um meio local seguro ou oriente o cadastro em Configurações. Não peça nem exiba chaves no chat.
3. `start` com `mode: montar` + `project`, ou `mode: limpar` + `input`.
4. Mostre `url` na resposta. Não chame ferramenta de browser para abrir a página, a menos que a pessoa peça.
5. `stop` quando a pessoa encerrar.

Pagos: `allowPaidModel` / `allowPaidVisual` só com consentimento explícito. Não disparam chamada sozinhos.

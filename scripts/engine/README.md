# Motor incluído

`video-agent-kit.bundle` contém o commit original
`d9fe30076c00ce2968d570622dd22ba068337568`, obtido do clone local.
`local-engine.patch` registra as alterações locais de condense/PT-BR e render
em 22/09/2026. A licença MIT original está em `LICENSE` e dentro do bundle.

`node scripts/setup.mjs` clona esse arquivo local e aplica o patch, sem acessar
um repositório remoto do motor. O destino continua sendo
`work/video-agent-kit-plugin`; instalações existentes são preservadas.
O patch inclui `drop_filler_spans` em `condense_plan` (corte de cacoetes por
palavra, a partir do arquivo de spans que o app gera): o app detecta o trecho em
`mcp/ve_tools/condense.py` e, sem ele, recua para `--drop-fillers hard`. Um motor
já instalado com o patch anterior é preservado pelo setup, que avisa do recuo;
para receber o trecho, mova `work/video-agent-kit-plugin` e rode o setup de novo.
Os patches individuais antigos são referências; o setup aplica somente
`local-engine.patch` e `first-audio.patch`. O segundo permite que o índice e o
plano da Limpeza meçam a primeira faixa de áudio, como o render, sem mudar a
seleção da Montagem. Rode
`node scripts/setup.mjs --engine-only` para atualizar uma instalação do bundle
com apenas o patch anterior. Clones com edições locais não são alterados.

O bundle não inclui ambientes Python, modelos, credenciais ou mídias.
A instalação completa ainda precisa de internet para dependências e modelos.
O ZIP de distribuição deve conter este diretório inteiro.

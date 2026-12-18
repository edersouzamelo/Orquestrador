# Prévia visual do seletor de IA (OrqArq, ORQ-P01)

Protótipo funcional do módulo **Custos de IA**. Componente reutilizável em
`ui/orq-gateway/selector.js` e `selector.css`; não foi montado no painel
autenticado de produção. O servidor de desenvolvimento
`dev/gateway-preview/server.js` conecta o componente ao gateway Node real
da EDE-386 em modo exclusivamente simulado. A página de prévia preserva
as cores e a linguagem do OrqArq. Não simula uma sessão autenticada real.

## Executar localmente

Requer Node.js 22 ou posterior. Sem instalação de dependências de runtime.

```sh
node dev/gateway-preview/server.js
```

Abrir **http://127.0.0.1:4173** no navegador da mesma máquina. O serviço
só escuta em loopback. Para encerrar, Ctrl+C no terminal. Não implantar
esse servidor em Vercel, ambiente público ou produção. Não incluir seus
arquivos de ensaio em artefato de produção.

A prévia usa saldos deliberadamente fictícios de US$ 15,00 (Anthropic)
e US$ 5,00 (OpenAI) e teto agregado fictício de US$ 0,05. Não são valores
reais do proprietário. Nenhum dado, senha, chave, cookie ou token do
painel de produção é solicitado. O servidor usa somente a fixture
sintética e o gateway de simulação. Não chama APIs externas: nem
provedor de IA, GitHub, Linear ou Supabase.

## Fluxos de homologação

1. **Automático:** Solicitar seleção. A proposta recomenda Claude pelo
   maior saldo elegível; contador de chamadas permanece zero. Autorizar
   seleção; executar ensaio e verificar o contador do Claude.
2. **Crédito insuficiente:** escolher o cenário correspondente e
   executar, ou usar Esgotar saldo ativo. A primeira opção simula uma
   resposta do provedor; a segunda modifica somente a carteira de ensaio.
   A troca é proposta sem chamada ao GPT. Recusar e pausar; solicitar
   nova seleção manual, autorizar e executar explicitamente.
3. **Manual:** selecionar provedor/modelo entre as opções permitidas e
   solicitar seleção. Mudança de modelo exige autorização específica.
   Modelo inelegível não executa e o usuário pode selecionar outro.
4. **Cobrança incerta:** no cenário correspondente, a reserva permanece
   retida e ambos os destinos ficam bloqueados. O ensaio não demonstra
   reconciliação persistente. Reiniciar ensaio apenas descarta o estado
   local fictício (não é resolução de uma cobrança real).
5. A tela exibe carteiras individuais, total informativo, teto, valores
   de uso/reserva, modelo autorizado, status, proposta com motivo,
   reserva máxima e validade, contadores e histórico. Expiração, seleção,
   confirmação e autorização são revalidadas pelo gateway; não há
   segundo algoritmo de roteamento na UI. A UI não repete automaticamente
   uma ação não confirmada por falha de comunicação.
6. Utilize Atualizar estado para recuperar uma resposta perdida; um
   reset invalida a sessão anterior. A UI apresenta valores em micros
   de USD (até seis casas) para reservas e consumo fictícios.

## Testes

```sh
node --test test/*.test.js
ORQ_CONTEXT_SNAPSHOT_DIR=/caminho/privado node --test test/*.test.js
```

Em 18/12/2026: **85/85 testes aprovados** incluindo as 3 provas privadas
offline do contexto/planejador/gateway preexistentes. Suíte pública:
82 aprovados, 3 omitidos. Sete novos testes: seis de serviço/HTTP e um
de integração dos eventos do componente via harness DOM contra o
gateway real (simulado), incluindo perda de resposta sem repetição,
esgotamento, confirmação, recusa, manual, bloqueio financeiro e reset.
A verificação HTTP comprova bind loopback, lista positiva de rotas,
bloqueio de origem externa, nonce, CSP e limites de requisição.
Todos os valores e o agente humano do ensaio são fictícios.

O teste opcional em `dev/gateway-preview/browser-check.js` usa Playwright
e Chromium (dependências **somente de teste**). Não executou neste ambiente:
o pacote Playwright está presente, porém o binário do Chromium está
ausente. Portanto **layout responsivo, aparência, acessibilidade
assistiva e comportamento no navegador real ainda não foram homologados**.
O CSS contém regras responsivas; o teste de navegador já inclui larguras
desktop/móvel, fluxos e ausência de requisições externas, mas precisa ser
executado num ambiente com Chromium funcionando:

```sh
ORQ_CHROMIUM_PATH=/caminho/chromium node dev/gateway-preview/browser-check.js
```

Opcionalmente configurar ORQ_PREVIEW_SCREENSHOTS_DIR para salvar
capturas na máquina do teste. Não incluir capturas privadas no Git.

## Limites de segurança e continuidade

O serviço da prévia é local e mantém toda a sessão em memória. Host,
Origin, nonce, CSP e restrições de rotas são medidas do ensaio local,
não autenticação de produção, autorização financeira nem isolamento
do executor. O operador fictício é fixado no servidor, nunca aceito
do cliente. O servidor não publica endpoints reais de aprovação ou
pagamento, nem altera o arquivo index.html existente. Não há dados
privados expostos pela API do ensaio. O painel autenticado, integração
visual final, autenticação da decisão, estados persistentes, controles
financeiros reais e APIs reais seguem pendentes. Antes de merge/deploy,
separar os arquivos de desenvolvimento do artefato público e fazer
a revisão/homologação no ambiente autenticado apropriado.

# EDE-389 | Preparação do livro de despesas de API
Data: 18/12/2026. Rascunho de engenharia, sem deploy ou ativação.

## Fronteiras
O Financeiro comercial e o simulador persistente em produção permanecem inalterados. Este código não usa os saldos fictícios como créditos reais. Não contém segredos, endpoint de serviço próprio, leitura de ambiente, SDK, fetch, compra, recarga, autorização real, nem integração com a tabela financeira. A execução do provedor continua fisicamente inexistente. A migração ainda não foi aplicada; a configuração de operador nasce desativada e pausada com limites zero.

## Contratos HTTP exclusivamente offline
`lib/orq-billing/provider-contract.js` produz corpos unsigned e imutáveis para os endpoints oficiais Responses e Messages, selecionando apenas os modelos candidatos da allowlist. Hash SHA-256 vincula o corpo exato à aprovação. Configura limites de saída, sem streaming, sem ferramenta externa, OpenAI sem armazenamento solicitado, tarifa standard. Claude usa a versão de API 2026-10-21, conforme documentação consultada. A compatibilidade do identificador, versão, formato de saída, serviço, região, preços e conta não foi validada ao vivo. O contrato usa o subconjunto estrutural do esquema; a validação completa do plano e referências já existe no planejador simulado e precisa ser ligada ao adaptador futuro. Um JSON analisável não é aceite de plano nem recibo de cobrança. Não registrar diagnósticos brutos.

Normalização de uso distingue tokens de entrada, saída, cache; uso/tarifa desconhecido, ferramentas, velocidade, região ou nível de serviço inesperados resultam em retenção, não em suposta cobrança nula. O resultado é apenas uma classificação preliminar. Nenhum retry, fallback ou envio é implementado.

Referências oficiais consultadas em 18/12/2026:
- https://developers.openai.com/api/reference/resources/responses/methods/create
- https://developers.openai.com/api/docs/guides/structured-outputs
- https://developers.openai.com/api/docs/guides/token-counting
- https://developers.openai.com/api/docs/guides/error-codes
- https://platform.claude.com/docs/pt-BR/api/http/messages/create
- https://platform.claude.com/docs/en/api/errors

## Livro candidato (SQL)
`lib/orq-billing/ledger-draft.sql` define schema próprio, não exposto, com cinco tabelas com RLS, permissões de anon/authenticated revogadas e funções security invoker. Não é migration de produção. Não cria usuário, role, credencial ou RPC pública.
- USD em milionésimos, arredondamento para cima da reserva. Preço versionado e imutável por ID, com fonte/confiança e validade; permite revogar confiança. Sem tarifa confiável, aprovação explícita ou contagem exata para o corpo, não reserva. Taxas, câmbio, modelos/tiers e preços reais ainda não validados; a reserva corresponde ao custo base dos tokens de um contrato padrão verificado, excluindo impostos e sobretaxas não validados. Não ativar sem teto conservador incluindo encargos pertinentes.
- Saldo referencial separado por organização/provedor, com margem de segurança, fonte e validade. Medição nova e posterior às liquidações só substitui referência quando não há pendências; consumo desde a medição e reservas são deduzidos sem duplicar liquidações anteriores. Consumo externo concorrente ainda exige dados atualizados/margem; não garante crédito disponível em tempo real.
- Tetos cumulativos por dia e mês em America/Campo_Grande, por projeto/mês, issue/projeto e execução. Reservas de períodos anteriores ainda abertas continuam contando. Bloqueio por linha do operador serializa as operações inclusive entre sessões; uma execução só é reivindicada uma vez e outras ficam bloqueadas enquanto houver despacho pendente. Redução de limite ou saldo revalidada antes da reivindicação. Admin deve respeitar o mesmo protocolo transacional para mudanças de configuração; o operador real não tem acesso direto às tabelas.
- Liquidação por uso verificado, liberação da diferença, cancelamento apenas antes do despacho, retenção na incerteza, conciliação com evidência autorizada e contabilização de eventual excesso sem ocultá-lo. A pausa permanece após a conciliação. Não liberar automaticamente uma requisição reivindicada, perdida ou vencida.
- A aprovação de cada solicitação vincula operador, carteira, preço, projeto, issue, execução, hash e máximo de custo, vale por até cinco minutos. O futuro serviço deve obter a contagem confiável sem chamadas não aprovadas, usar exatamente o corpo/modelo/endpoint/versão preparados e executar o envio *somente* após a reivindicação confirmada. Contagem estimada não basta. A seleção automática/manual continua apenas no simulador; a sugestão deverá usar o saldo elegível real, mas nunca trocar sem aprovação. O gate e os contratos ainda não estão interligados a transporte real.

## Evidências
- 112/112 testes Node aprovados no workspace, 18 novos testes de contrato; 94 anteriores não são todos de cobrança, e três dependem do snapshot privado local (não versionado). Os 112 incluem esses três casos privados. Sem rede para provedores.
- Execução SQL sintética no PostgreSQL do Civil em transação única com rollback; esquema separado, inexistência conferida após rollback. Verifica negativa por orçamento nos cinco escopos, limite exato, autorização, hash, preço, referência vencida, revisão de saldos, duplicidade, reavaliação antes do despacho, liquidação e arredondamento, cancelamento, retenção e conciliação, permissões. Sem alteração persistente de produção ou consulta a valores reais.
- Teste concorrente efetivo em sessões independentes ainda não realizado. O desenho usa FOR UPDATE e testes sequenciais de concorrência lógica. Realizar concorrência com banco descartável: criar dois pedidos sintéticos aprovados de mesmo operador, cada um igual ao teto de um pedido; na sessão A BEGIN e reservar mantendo a transação aberta; na sessão B BEGIN e tentar reservar o segundo; confirmar espera, COMMIT A, B deve receber BUDGET_EXCEEDED; ROLLBACK/COMMIT B conforme cenário. Repetir concorrência do mesmo requestId e dois operadores. Nunca executar essa prova com orçamento real ou no banco de produção.
- Próximas condições para ativação: EDE-388 provar isolamento/identidades e segredos de servidor; EDE-384 confirmar organizações, saldos observados e versão/preços e aprovar modelo e teto; homologar concorrência, contador exato, alertas e limites de provedor, integração autenticada de aprovação, serviço server-only de transporte sem repetição e reconciliação com recibos. Usar separação e reserva antes do primeiro envio. EDE-389/EDE-386 seguem In Progress. Nenhuma despesa autorizada por este rascunho.

### Offline integration: prepared wire contract (EDE-389)

The default in-memory gateway now invokes both pure provider wire adapters before
the existing local plan validator. The fixture reply uses each API's expected
envelope; no credentials, network transport, real usage or live wallet values
are involved. Synthetic usage and tariffs must not be used as real estimates.
An unexpected provider reply leaves consumption unknown and holds execution.

The private SQL draft adds `reserve_prepared` and `claim_prepared` checks
for identical operator, approval, request ID, SHA-256 of the unsigned body,
provider/model and token ceilings. The fixture test pins both synthetic body
digests to the JS implementation. The trusted future service must compute the
digest and exact input token count independently; callers must not be allowed
to claim an arbitrary digest or token bound. Low-level functions and the new
checked entry points remain inaccessible to anon/authenticated. No permissions
for a production service have been granted.

This is not an integrated persistent dispatcher: the JS gateway still uses its
fictional in-memory ledger, and the SQL draft is tested separately in a rolled
back transaction. Independent concurrent database sessions, actual provider
model availability, authenticated approval, verified tariff/balance, scoped
server identity and a real HTTP transport remain prerequisites for paid use.

## EDE-389 / EDE-391 | Persistência do despacho simulado

O novo `lib/orq-gateway/persistent-dispatcher.js` recebe a rota previamente
selecionada, contexto e identificadores da autorização. `describe` disponibiliza
somente provedor, modelo, hash do corpo unsigned e limites sintéticos; o contexto
é validado antes da reserva. A aprovação do banco precisa corresponder a esses
dados exatos. Nenhum componente autoriza uma troca de modelo sozinho.

`lib/orq-billing/postgres-ledger.js` é o adaptador server-side de consultas
parametrizadas ao schema privado de rascunho. Seu contrato `committedQuery`
exige uma consulta **autocommit independente e confirmada** por operação.
Não passar cliente dentro de uma transação aberta, nem implementar retry
automático. Um futuro serviço precisará do driver e identidade privados
específicos; nenhum foi provisionado ou instalado nesta entrega.

```mermaid
flowchart TD
 A[Seleção e aprovação da solicitação] --> B[Preparar e validar corpo unsigned]
 B --> C[Reservar e confirmar gravação]
 C --> D[Reivindicar despacho e confirmar gravação]
 D --> E[Executar apenas fixture offline]
 E --> F[Validar plano e uso sintético]
 F --> G[Liquidar e gravar resultado]
 C --> H[Sem confirmação: não executar de novo]
 D --> H
 G --> H
 H --> I[Consultar tentativa persistida]
 I --> J[Reserva expirada sem despacho: cancelar]
 I --> K[Despacho abandonado: reter e pausar]
 I --> L[Tentativa encerrada: não repetir]
```

- A autorização de despacho ocorre **somente** depois de confirmação de reserva
  e claim em commits distintos. Erro de comunicação em qualquer fase retorna
  `LEDGER_UNCERTAIN`, sem repetir, mudar de rota, liberar valor ou exibir plano.
- A tentativa e seu histórico de transições passam a ser mantidos em tabelas
  próprias. Liquidação simulada registra código e digest do plano, não texto
  bruto. Com erro de validação, débito conhecido pode ser liquidado, mas a
  operação é pausada. O histórico não é apagado na recuperação.
- Uma reserva jamais reivindicada pode ser cancelada quando a autorização
  expirar ou for revogada; uma tentativa reivindicada continua bloqueada,
  mesmo se ninguém receber a resposta do banco. Após 60 segundos ela pode
  passar para retida e pausar o operador. Nem a recuperação nem o relógio
  liberam cobrança desconhecida. Conciliação explícita continua obrigatória.
- O teto de tokens da fixture não é uma contagem real. O despacho não recebe
  segredo, não implementa HTTP nem possui permissão de gastar.
- A nova faixa de execução é candidata server-only. O seletor e simulador
  de produção existentes permanecem intactos. A ligação ao endpoint
  autenticado, a concessão de uma identidade mínima do banco, a persistência
  de fila por issue/revisão, a resposta de plano completo e a homologação
  concorrente em sessões PostgreSQL independentes permanecem pendentes.

### Evidência de 18/12/2026

1. 135/135 testes Node (incluindo snapshot privado local e isolamento). Casos
   negativos incluem rejeição antes do claim, perda da confirmação de cada
   etapa, cancelamento, duplicidade, dados alterados e nova instância.
2. Interrupção real de três processos Node após o commit de cada ponto
   (reserva, reivindicação, liquidação) usando SQLite persistente **somente
   como dublê de teste**; o processo novo consultou a tentativa e não
   reivindicou nem finalizou duplicatas. Isso não é teste de driver PostgreSQL.
3. `test/sql/generate-dispatcher-roundtrip.js` gera, a partir das chamadas
   reais do adaptador Node, provas SQL com valores sintéticos para ambas as
   rotas escolhidas pela catraca; replay executado no PostgreSQL com os
   testes existentes e `test/sql/ledger-recovery-test.sql`, numa única
   transação revertida. Foram conferidos resultados, custo sintético,
   sequência do histórico, duplicidade após nova instância, recuperação e
   bloqueio de acesso público. Não é ensaio de commits PostgreSQL em sessões
   independentes nem implantação do executor. O schema candidato não
   permanece no banco após o rollback.

## Conexão privada e prova de sessões independentes | EDE-388 / EDE-389 / EDE-391

Foi preparada uma segunda camada candidata `ledger-access-draft.sql`, separada
do livro e da interface atual. Ela não cria senha nem login real. A função
privada com privilégios é propriedade de uma role NOLOGIN, NOBYPASSRLS, com
acesso apenas às operações necessárias. A role de trabalho não recebe
USAGE no schema/tabelas do livro nem permissões de administração. Seis funções
em schema privado verificam a identidade de conexão (`session_user`, OID e
nome da role vinculada a um operador), vínculo ativo e atributos mínimos;
políticas RLS limitam igualmente os dados acessíveis ao proprietário das
funções. Aprovações, preços, carteiras e conciliação não são ações do worker.
Nenhuma função é concedida a anon/authenticated. O login real e o segredo
continuam pendentes, não devendo ser compartilhados com o navegador.

`private-postgres.js` adapta o gateway para as seis funções privadas e
implementa um contrato para pool dedicado no servidor, com parâmetros
vinculados, BEGIN/COMMIT por ação, limites de espera e descarte da conexão
em caso de confirmação incerta. Não faz retry, não aceita SQL arbitrário
nem expõe diagnóstico do banco. O pool precisa ser instanciado com driver
homologado, TLS com verificação e credencial específica; nenhum driver ou
segredo real foi instalado/configurado.

A prova `test/postgres/live-ci.cjs` foi preparada para um PostgreSQL 17.6
descartável, somente no GitHub Actions para a branch de teste de repositório
público, sem Supabase, provedores LLM, segredos ou dados reais. Ela usa
logins reais sintéticos, sessões psql independentes e observa o lock no
PostgreSQL antes de permitir o commit da concorrente. Inclui: teto
cumulativo, duplicidade, isolamento entre operadores, reivindicação única,
fluxo completo dos dois adaptadores, persistência de histórico, negativas e
revogação do vínculo. O transporte psql é fixture de CI, não o driver de
produção. A suíte Node local passou 139/139. Observar o resultado do job
antes de considerar homologados os testes PostgreSQL. Não aplicar a
migração de roles em Supabase Civil nem conceder acesso de produção sem
homologação e provisionamento separado. Sem custos de API ou novo projeto.

### Resultado confirmado da prova CI

[Execução GitHub Actions #1](https://github.com/edersouzamelo/Orquestrador/actions/runs/50434515482),
commit `4fc1bf8ea509e5ee90da246b541ce96f3a921083`: conclusão success.
16/16 testes Node direcionados e seis grupos PASS nos logs PostgreSQL:
serialização do teto cumulativo com lock real, deduplicação concorrente,
operadores distintos, claim exclusivo, ambas as simulações com chamadas
SQL scoped e histórico persistido, escopo de acesso/revogação. A evidência
é de um serviço PostgreSQL descartável, não de autorização ou implantação
no Supabase Civil. O futuro pool real deverá repetir o protocolo de
homologação com credencial mínima e TLS verificado antes da ativação.

### Instalação aditiva desativada no Civil | 19/12/2026

Migração `orq_pilot_private_ledger_disabled` aplicada e confirmada no histórico
Supabase (versão `20261219043345`). O livro privado e o vínculo do worker
estão instalados permanentemente, isolados do painel de demonstração e do
Financeiro comercial. O gerador `node lib/orq-billing/generate-civil-migration.js`
produz a migração (a execução acrescentou limites locais de 3 s para lock
 e 20 s para statement). O ensaio gerenciado passou em transação revertida
antes da instalação. O administrador gerenciado não é superusuário: após
a transferência de propriedade de funções, é necessário aplicar ACLs na
identidade proprietária via SET ROLE e revogar depois a opção SET. A
primeira tentativa de ensaio falhou na asserção de ACL e foi revertida;
a correção foi testada antes da instalação efetiva.

Verificação por catálogo e consultas exclusivas aos objetos novos:
7 tabelas com RLS; 6 funções autorizadas ao worker; zero concessões de
execução a PUBLIC, anon, authenticated e service_role; nenhum acesso à
aplicação existente autorizado ao worker; proprietário das funções sem
tabelas próprias; grant de proprietário a postgres sem SET/INHERIT.
Permanecem 12 relações do esquema orquestrador, sem alteração pelas migrações
novas. Operador pausado, desativado, com cinco tetos zero; vínculo desativado;
role exclusiva NOLOGIN; 0 carteiras, preços, aprovações e tentativas.
Não foi ativado login, criado segredo, instalado driver de produção,
feito deploy ou chamada HTTP de LLM. Nenhum crédito consumido.

`private-pool-config.js` prepara a configuração server-side de um pool
injetado: usuário exclusivo, conexão direta ou Supavisor session pooler
na porta 5432, nome correspondente ao projeto, TLS com CA e verificação
obrigatória de hostname, máximo de duas conexões, espera limitada. Sem
URL de conexão, senha, certificado ou host reais no código. Os testes
verificam as negativas e a injeção do pool. Suíte local: 143/143.

A integração Vercel retornou 404 para projeto e equipe verificados;
o painel autenticado confirmou o projeto existente. Não criar uma
credencial órfã nem fornecê-la ao frontend ou à prévia: falta instalar e
homologar um driver real em ambiente servidor autorizado, conferir o host
exato e a CA no Supabase, configurar segredo exclusivamente no servidor,
ativar o login restrito para prova controlada e verificar sessão real e
negativas antes de qualquer autorização do vínculo ou orçamento. O
ponto de parada mantém a estrutura implantada sem acesso operacional.

### Driver real e prova do transporte | 19/12/2026

Driver `pg` 8.16.3 em `server/private-pg/`, lockfile versionado e install
sem scripts. Auditoria npm: zero vulnerabilidades conhecidas no momento
da consulta. [GitHub Actions](https://github.com/edersouzamelo/Orquestrador/actions/runs/50444995422),
commit `9e60f8411eba948119d7bff73f4a6b00c2290713`, dois jobs aprovados. Em um
PostgreSQL 17.6 descartável, o driver real estabeleceu TLS com certificado
verificado; negou CA não confiável, hostname errado e senha inválida. O
login restrito não acessou tabelas nem role proprietária; operação fora
do vínculo foi negada. O adaptador parametrizado atuou no banco descartável,
a revogação do vínculo teve efeito e a contagem de tentativas permaneceu zero.
Isto não é uma conexão ao Supabase Civil nem à Vercel.

`vercel-probe.cjs` oferece uma futura chamada fixa de prova, sem função
HTTP publicada nesta branch: somente POST, runtime de produção, flag
explícita, token de alta entropia em header validado por hash constante,
sem SQL recebido, sem corpo interpretado, sem logs de segredos, somente
resultado booleano. Preview/desenvolvimento, falta de autorização e
resultado parcial falham fechados. Suíte local 147/147.

**Plano para a prova operacional:** manter o site atual e preferir deploy
staged de produção com domínio não atribuído (`--prod --skip-domain`)
após restaurar a visibilidade do projeto pela integração Vercel, ou
homologar release mínima sem alteração de UI. Antes do deploy, confirmar
host oficial Supavisor e CA no dashboard Civil, provisionar segredo apenas
no servidor, usar login exclusivo temporário com prazo de validade,
verificar a identidade e negações e voltar a NOLOGIN/rotacionar o segredo
se a prova falhar ou terminar. Não conceder senha Civil a Preview, GH Actions,
frontend, nem habilitar o vínculo nem limites positivos de gasto. O painel
Vercel confirma o deploy `bf298d5` ativo; o conector retorna 404 e a tela de
criação para a branch de desenvolvimento oferece somente Preview. Não houve
mudança de domínio, ambiente, credencial, branch main ou produção. A conexão
real Vercel→Civil continua pendente.

### Prova Vercel–Civil e preparação OpenAI | 19/12/2026

A prova isolada anterior retornou `{"ok":true}` no servidor Vercel via
pooler Civil, com TLS verificado, sessão de identidade restrita e negações
de tabela, role proprietária e fora de escopo. [Implantação staged](https://vercel.com/edersouzamelo-4267s-projects/orquestrador/x7dHbuzfERKcHKRkekNZhbQZ13px),
[commit de prova](https://github.com/edersouzamelo/Orquestrador/commit/cfcc13535c0975694133cdd9e70dd96882c2e30c).
Login revogado, segredo temporário removido, operador pausado, tetos zero,
vínculo desligado e zero carteiras/tentativas. A [reversão](https://github.com/edersouzamelo/Orquestrador/commit/1685756faa2010b9ac15a806f045462dcf7a528f)
restaurou a árvore original de main, domínio ativo preservado. O conector
Vercel ainda respondia 404; a prova pelo painel foi conclusiva para o DB.

`server/openai/transport.cjs` prepara a conexão da Responses API usando
o contexto já validado, requisição exata com digest, sem tools, sem
persistência de resposta no provedor, timeout e tamanho de resposta
limitado. Necessita flag explícita, chave server-side e implementação
real de `claimPaid` e `recordProviderReceipt`. Não há integração
automática com o livro simulado: ele não possui esses métodos. Não
está importado por rota, worker ou interface; testes usam apenas fetch
e livro fictícios. Não há fallback, retry ou liberação automática de
reserva; qualquer resposta permanece retida para conciliação, inclusive
a que contém plano candidato (ainda sujeito à validação semântica local
e aprovação humana). Não gravar chave em repositório nem enviar ao browser.

**Próximo ensaio mínimo:** selecionar OpenAI e contexto de teste; provisionar
chave restrita de projeto apenas no servidor; conferir saldo e preço atuais;
obter consentimento para envio do contexto e contagem de tokens pelo endpoint
oficial, sem pressupor gratuidade da contagem; amarrar autorização de uso único
ao digest, modelo, projeto/credencial, quantidade verificada e teto aprovado.
Implementar e testar o gate real de reserva/claim exclusivo e o registro do
recibo retido, separados do simulador. Só então permitir uma chamada paga
expressamente autorizada, em implantação isolada, sem ferramenta de escrita.
Não ativar produção, renovar automaticamente ou encadear uma segunda chamada.
A resposta de teste é candidata, não autorização para código, commit ou PR.

### Vínculo do transporte OpenAI ao livro privado | 19/12/2026

Candidato de migração incremental `paid-gate-draft.sql`: role NOLOGIN
de pagamento separada, escopo e atestado de aprovação exclusivamente
administrativos, identificação de projeto OpenAI e SHA-256 da chave (não
a chave). O banco reserva e reivindica o despacho de forma atômica,
reaproveitando os limites existentes. O operador pago não pode ser usado
pelo simulador, e a identidade paga não pode chamar finish_simulated.
O recibo registra somente códigos de resultado, tokens e IDs do provedor,
retém integralmente a reserva e pausa o operador. Não há liquidação de
gasto fictício ou repetição automática. A autorização também é vinculada
ao corpo, modelo, limites e requisição. Provisionamento futuro exige
operador exclusivo, login restrito, scope e aprovação explícitos,
verificação de preço/saldo e contagem, autorização de envio, chave
exclusivamente de servidor e identidade de projeto conferida.

`server/private-pg/paid.cjs` une driver TLS já homologado e adaptador
OpenAI, usando role própria. Não há rota, segredo genuíno, login novo,
saldo positivo nem implantação. Testes locais exercitam o contrato;
CI descartável exercita TLS e PostgreSQL reais com credenciais sintéticas
e fetch falso, incluindo isolamento das duas identidades, reserva,
aprovação, projeto/chave, concorrência, recibo e retenção. Não alterar
o Civil antes do resultado de CI e da revisão de ACLs do Postgres
gerenciado; configurar/alterar a autorização e o escopo sob o lock do
operador, sem despachos pendentes. A prova real com OpenAI continua
condicionada a autorização humana.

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

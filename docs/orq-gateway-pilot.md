# Gateway multiprovedor (ensaio exclusivamente offline)

As duas APIs são simuladas pelo mesmo contrato de planejamento ORQ-P01
validado anteriormente. Os nomes de modelos designam destinos fictícios;
a disponibilidade, a qualidade, o preço efetivo e a resposta de cada API
não foram verificados por esta implementação. A fixture é escrita pelo
mantenedor. Não há HTTP, SDK de IA, chave, rede, endpoint público, integração
com a interface de produção nem alteração em banco de dados.

O gateway em `lib/orq-gateway/gateway.js` aceita resultados do coletor
congelado por meio de `run(contextResult, {requestId, signal})`. Reutiliza
a validação do cliente preexistente e envia a seleção fixa do catálogo ao
adaptador de simulação correspondente. Interface server-side de ensaio:

- `view()`: saldo estimado, idade/validade, reservas, consumo e trilha;
  catálogo estático e estado da seleção, sem chaves ou dados brutos.
- `requestSelection({mode:'auto'})`: recomendar o provedor elegível com
  maior saldo disponível após reservas/consumo. Empate preserva a escolha
  ativa quando elegível, senão usa ordem estável. Considera orçamento,
  expiração, validade da observação e custo máximo de cada opção.
- `requestSelection({mode:'manual',model:'gpt-6-luna'})`: escolher opção
  permitida, sem substituir automaticamente o modelo indisponível. A
  alternativa é somente recomendação.
- `decide(proposal.id,'approve'|'deny',actor)`: a proposta é específica,
  expira, revalida a escolha e só pode ser consumida uma vez; aprovar é
  necessário inclusive antes da primeira seleção. Recusar pausa a fila.
  Retomar explicitamente com nova seleção. O ator é uma identificação
  fictícia, não identidade autenticada.
- `refreshWallet(provider,snapshot)`: observação manual sintética com
  saldo em micros de USD, timestamp e expiração, sem repetir observação
  antiga; não reseta o teto agregado. Validade desconhecida é inelegível;
  idade padrão de 24h, prazo da proposta 5min (configuráveis na simulação).
- `run`: reavalia a escolha antes de toda chamada. Reserva o pior custo
  calculado com tarifas fictícias e os limites máximos do planejador.
  Reserva, trava de execução e registro do identificador ocorrem antes
  do primeiro await; uma tentativa por ID. Contabiliza uso simulado,
  devolve excedente da reserva e separa claramente custo real (zero).
  Falta de crédito informada com cobrança conhecida bloqueia o provedor
  e propõe alternativa; exige autorização e novo identificador de
  execução. Rate limit, erro, cancelamento e timeout não disparam fallback.
  Cobrança desconhecida ou acima do teto retém a reserva, bloqueia todos
  os destinos e requer reconciliação. O ensaio não oferece recuperação
  automática dessa condição; a resolução persistente pertence à EDE-389.

Fluxo: seleção -> proposta -> confirmação -> elegibilidade e reserva
-> adaptador simulado -> validação local -> contabilização fictícia
ou bloqueio. Nenhuma seleção ou decisão permite gastos reais.

## Testes e evidência

```sh
node --test test/*.test.js
ORQ_CONTEXT_SNAPSHOT_DIR=/caminho/privado node --test test/*.test.js
```

A suíte cobre ambos os adaptadores com a fixture determinística, escolha
por saldo, substituição autorizada e negada, mudança de modelo, proposta
vencida/desatualizada, orçamento, reserva, reenfileiramento, bloqueios,
concorrência, falta de créditos, rate limit, cobrança incerta, validação
do contexto, e prova privada offline com o mesmo contexto congelado nos
dois fornecedores. Não publicar os arquivos privados da prova.

## Limites e continuidade

Os valores dos saldos e tarifas usados nos testes são fictícios e não são
os créditos pessoais do proprietário. A aritmética em micros de USD é
determinística e inclui arredondamento para cima; não é cotação nem livro
real. A seleção é a política do gateway local, não de uma plataforma
externa. A trava e o diário só valem **dentro de uma instância em memória**.
Não garantem idempotência, atomicidade ou auditoria após reinício,
execução paralela em outras instâncias, ou autenticação humana. Não há
prova de isolamento da execução conectada, suporte de modelo real ou
custo efetivo. O seletor visual e a fila persistente ainda não estão
implementados. A EDE-386 continua em andamento, e EDE-389/EDE-391 recebem
esta prova de arquitetura, sem homologação financeira ou autorização
para usar API paga. Nenhum merge, deploy ou ativação de recarga.

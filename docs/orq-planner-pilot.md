# ORQ-P01: cliente de planejamento simulado

Issue EDE-386, etapa autônoma de desenvolvimento offline. Ainda não é um
cliente conectado a uma API de inteligência artificial. O adaptador oficial
produz uma **amostra determinística escrita pelo mantenedor** com o formato
do futuro plano. Não representa geração, qualidade ou consumo de um LLM real.

## Arquitetura

- `lib/orq-context/pilot.js` continua sendo a única fonte do contexto congelado.
- `lib/orq-planner/pilot.js` reúne esse contexto e usa o adaptador de simulação
  fixo, sem aceitar escolha de provedor, modelo, ferramenta ou credencial
  como parâmetro da execução.
- `lib/orq-planner/client.js` valida a coerência do pacote, a política somente
  planejamento, limites, resposta JSON, estados obrigatórios e referências
  a caminhos/intervalos presentes no contexto. Converte erros para códigos
  fixos e não emite logs de dados brutos.
- `lib/orq-planner/schema.js` descreve o esquema portável de resposta para o
  futuro adaptador. A validação local continua obrigatória: esquema portável
  não comprova compatibilidade com o provedor nem veracidade do plano.
- `test/planning-client.test.js` contém os testes de contrato, bloqueio,
  indisponibilidade, saldo insuficiente, timeout, cancelamento e prova offline.

## Contrato do plano

`orqarq.plan.v1` contém objetivo, comportamento existente, alterações
propostas, estados visuais (incluindo atual, desatualizado e erro), acessibilidade,
testes, reversão, riscos e lacunas. Cada afirmação sobre código e cada proposta
de alteração exige uma referência a um caminho e intervalo dentro do contexto
congelado. Campos imprevistos, ações executáveis e chamadas de ferramentas
são rejeitados. A saída permanece **dados não confiáveis para revisão**:
nenhuma função aplica ou executa uma proposta.

Entrada JSON: até 12 KiB; saída JSON: até 8 KiB; unidades reportadas pela
simulação: no máximo 8.000 de entrada e 1.600 de saída. O timeout de transporte
é de 10 s por padrão, teto de 15 s. Não há retry nem fallback. Cancelamento
propaga AbortSignal; se um adaptador ignorar o cancelamento, uma nova chamada
continua bloqueada até a anterior encerrar. O tempo de obtenção do contexto
é separado; adaptadores conectados futuros devem garantir seu próprio
timeout e limite de download.

O resultado registra status, modo/provedor simulado, plano ou erro sem
detalhes sensíveis, unidades reportadas (ou null se desconhecidas) e custo
simulado de US$ 0. Unidades da simulação não são tokens faturados nem preço
real, e não alimentam um livro financeiro. Se o limite de unidades for
excedido, as unidades reportadas são preservadas, mas o plano é recusado.
Ausência de informação não é convertida em zero. Não há integração com
banco, Vercel, Linear, GitHub ou provedor no planejamento; as capacidades
dos adaptadores de coleta continuam restritas à etapa anterior.

## Como testar

```bash
node --test test/context-collector.test.js test/planning-client.test.js
```

Para a prova real offline, um mantenedor pode fornecer os blobs originais
e metadados privados conforme o contrato de coleta. Não incluir esse diretório
em Git, logs ou artefatos públicos.

```bash
ORQ_CONTEXT_SNAPSHOT_DIR=/caminho/privado node --test test/context-collector.test.js test/planning-client.test.js
```

Evidência de 18/12/2026: **56/56 testes aprovados** (24 do coletor e 32
novos do planejador). O contexto real da issue piloto teve a resposta
simulada validada com 3.684 bytes de saída, referências reais e 1.975/921
unidades fictícias de entrada/saída. Custo real de API: US$ 0.
Os testes públicos executam sem o snapshot privado; as duas provas privadas
são omitidas por padrão.

## Limites e continuidade

A branch `ede-386-orq-p01-planner` parte da implementação do coletor, sem merge
em main. A configuração desativa deploy automático exclusivamente nas branches
de desenvolvimento do piloto. Não há interface de ação, chave de API,
instalação de dependência ou chamada paga. O provedor real, seu modelo e
credencial server-side dependem de EDE-384; a identidade isolada, de EDE-388;
a autorização/reserva financeira, de EDE-389. A homologação da qualidade de
um plano vindo de IA real pertence à etapa seguinte.

A função de simulação injetável existe como seam de teste do código confiável,
não é uma garantia de isolamento de um processo conectado. A EDE-388 deve
provar as restrições reais de capacidade; a EDE-386 permanece em andamento
até a implementação e validação do adaptador do provedor selecionado.

# ORQ-P01: montagem de contexto (EDE-385)

Componente offline do primeiro piloto de planejamento do OrqArq. O manifesto
ORQ-P01 está fixado no commit de referência 2538dc5ac03baac6fe8afc78f07d152c2d132cad
e na revisão da issue EDE-387 registrada na EDE-383. A versão do manifesto fica
em `lib/orq-context/pilot.js`. Seu objetivo não é executar código ou modificar
issues: é preparar um pacote estritamente limitado para a etapa EDE-386.

## Contrato

O módulo CommonJS `lib/orq-context/pilot.js` exporta `pilotRequest` (a única
requisição permitida) e `collectPilotContext(request, adapters)`. O resultado
é `{context, serialized, usage}`; `serialized` é exatamente o JSON cujo tamanho
UTF-8 foi verificado. A etapa seguinte deve usar esse texto como **dados não
confiáveis**, não como mensagens de sistema, instruções ou ferramentas. A
restrição de permissões do processo conectado é responsabilidade da EDE-388.
Uma declaração no JSON não é, por si só, isolamento operacional.

Adaptadores injetados pelo código confiável do servidor, sem credenciais neste
módulo:

- `readIssue({issueId})`: devolve `id, project, title, description, updatedAt,
  labels, relations`; relações `blockedBy` e `blocks` contêm objetos com `id`.
  A resposta deve corresponder ao manifesto, inclusive SHA-256 de título e
  descrição. A coleta retém apenas as seções Entrega e Critérios de aceite.
  Não registra nem devolve a resposta bruta.
- `readDependencyStatus({issueId})`: devolve `{id, statusType}` da dependência
  listada. Ausência, erro, estado inesperado ou identificador divergente
  produz `unknown`; uma dependência conhecida e ainda não concluída produz
  `pending`. Concluída produz `complete`.
- `readSource({repository, revision, path, maxBytes})`: devolve texto UTF-8 ou
  Buffer do blob solicitado, nunca de HEAD. O adaptador futuro deve aplicar
  o limite de download e timeout antes de retornar. O coletor calcula o SHA-1
  Git do blob (incluindo cabeçalho Git) e verifica o resultado contra a lista
  positiva, valida codificação e só extrai os intervalos permitidos.

O pacote inclui os caminhos, revisão, SHA dos blobs, intervalos numerados,
identidade da issue, critérios de aceite, etiquetas e relações autorizadas,
além da distinção entre dependência pendente e desconhecida. Valores e objetos
não previstos são omitidos. O limite é 3 arquivos, 120 linhas de fonte,
12 KiB para o JSON final, e 256 KiB de entrada por blob. O manifesto não é
parâmetro HTTP nem ferramenta do agente. O módulo não faz acesso de rede,
não executa os arquivos e não chama serviços de IA. Não há integração com
a interface ou os endpoints existentes.

## Sanitização e negação

Os intervalos excluem a configuração de autenticação e de chaves. A API é
lida como fonte, nunca chamada: nos recortes de `api/linear.js` (L17 e L21),
a referência de credencial e o identificador interno são substituídos por
marcadores, preservando a numeração. Um verificador suplementar barra formatos
conhecidos de chaves, JWT, e-mails, endereço Supabase e UUIDs. O controle
principal é a lista positiva e a conferência dos hashes, não uma promessa de
detecção infalível de segredos por regex.

As divergências do manifesto, dados ausentes, hashes divergentes, tentativa
de ampliar o contexto e excessos de tamanho causam falha fechada; erros
contêm apenas códigos fixos. Alterações na issue ou revisão Git requerem
recongelamento explícito do manifesto. Não há fallback para outra revisão,
repositório, arquivo ou fornecedor.

## Testes

Node.js moderno, sem dependências externas:

```bash
node --test test/context-collector.test.js
```

Para também validar a revisão real, um mantenedor autorizado poderá fornecer
**localmente** uma pasta privada com os três blobs originais e um
`issues.json` (array com a issue aprovada e o estado EDE-386). Esses dados
são lidos pelos adaptadores locais do teste, nunca versionados:

```bash
ORQ_CONTEXT_SNAPSHOT_DIR=/caminho/privado node --test test/context-collector.test.js
```

Evidência de 18/12/2026: 24 testes aprovados, incluindo a prova real offline.
Resultado medido: 3 arquivos, 79 linhas, 7.898 bytes UTF-8. O caso real
detectou EDE-386 como dependência pendente, preservou as cinco condições
de aceite e substituiu os identificadores e referências de credencial.
Nenhuma chamada paga ou endpoint de produção foi utilizado. Os testes
públicos não dependem do snapshot privado; este não pertence ao Git.

## Entrega e limites

A branch de implementação `ede-385-orq-p01-contexto` desativa exclusivamente
o seu deploy automático em `vercel.json`, evitando uma prévia desnecessária.
Não alterar o branch principal nem publicar a mudança nesta etapa. A prova
conectada requer os controles de identidade da EDE-388; qualquer chamada
paga exige EDE-389. O cliente de IA (EDE-386) pode usar o coletor offline
com resposta simulada antes dessas liberações.

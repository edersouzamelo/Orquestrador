# EDE-388 | Fronteiras de acesso e ensaio operacional ORQ-P01
18/12/2026. Rascunho de desenvolvimento, sem habilitar execução conectada.

## Inventário e matriz de acesso
Dados do repositório, não credenciais. A main continua com o painel autenticado e o sincronizador existente `api/linear.js`, que usa a variável server-side `LINEAR_API_KEY` e atualiza cache. Isso é um serviço de produção, não um leitor autorizado do piloto. Não se consultou o valor da variável, nem se alteraram credenciais/escopos ou integrações.

| Identidade / componente | Ambiente | Permissão necessária | Proibições e estado |
| -- | -- | -- | -- |
| Mantenedor humano / desenvolvimento convencional | GitHub do OrqArq, Linear, Vercel, Supabase | Manutenção explicitamente autorizada por tarefa | A identidade conectada à sessão possui escrita e não pode ser entregue ao piloto. Separação por processo e ausência de conectores na prova local. |
| Coletor confiável / broker ORQ-P01 | Serviço de leitura separado da aplicação de produção (a provisionar); no ensaio, snapshot congelado local | GitHub público, apenas repo, SHA, 3 caminhos; Linear EDE-387 e status de EDE-386 | Sem PR, escrita, comentários, transições, merge, deploy ou banco. Não usar token de sincronização existente. Broker ainda não conectado. |
| Planejador ORQ-P01 | Subprocesso descartável local, somente contexto sanitizado via stdin | Calcular plano e devolver documento; nenhuma ferramenta, credencial, sistema externo ou arquivo fonte bruto | Não possui acesso GitHub, Linear, IA, Vercel, Supabase, produção, Financeiro, rede, ambiente do mantenedor ou shell. Prova local realizada, não execução em produção. |
| Serviço gateway de IA | Backend dedicado, posterior ao aceite EDE-388/389 | Chave de projeto/workspace específico do provedor, reserva/claim aprovados e contrato de requisição fixo | Nenhuma credencial nos processos de código, frontend, contexto, telemetria ou logs. Sem chave de administração/faturamento; não configurado; rede bloqueada no piloto. |
| Serviço de escrita GitHub futuro (EDE-392 a EDE-395) | Repositório descartável cuja autorização ainda deve ser concedida | Identidade própria de criação de branch/commit/PR, escopo mínimo, proteções de branch | Sem merge/deploy/admin; main e demais projetos proibidos. Não provisionado. |
| Serviço Linear futuro (EDE-397) | Escopo de teste aprovado | Atualização controlada de status/comentário, não segredo do leitor | Sem acesso geral/admin; não provisionado. |
| OrqArq público / produção | Vercel main e Supabase Civil | Autenticação existente, fila, simulator de Custos de IA e Financeiro privado | Proibidos para o executor. A RPC de sincronização grava cache; não invocar. DB, chaves, custos reais e carteiras fictícias não acessíveis ao piloto. Sem mudança. |

### Lista positiva (manifesto EDE-383, já congelado)
- Repo `edersouzamelo/Orquestrador`, revisão `2538dc5ac03baac6fe8afc78f07d152c2d132cad`. Somente `index.html`, `api/linear.js`, `theme.css`; hashes de blob, recortes, máximo 3 arquivos, 120 linhas e 12 KiB do contexto permanecem em `lib/orq-context/pilot.js`. A issue-alvo é EDE-387; *apenas status*, não descrição/comentários, de EDE-386 é exceção de metadados do manifesto.
- `lib/orq-isolation/read-gate.js` aceita exatamente três operações e argumentos fixos, rejeita antes do backing qualquer repo/HEAD/caminho/issue divergente ou campo extra. Não expõe método genérico GraphQL/Git/HTTP, escrita, permissões ou credenciais. Backing do ensaio é estático, fornecido pelo mantenedor. O coletor existente mantém verificação de hash, saneamento, teto e tratamento da fonte como dado inerte.
- Excluídos todos os demais repos, projetos, revisões, `.env`, credenciais, anexos, histórico, usuários, banco, deploy, funções RPC e toda informação financeira. Nenhum envio a LLM ou outro serviço.

## Isolamento operacional local
O broker roda fora do worker, coleta fontes verificadas e entrega exclusivamente o contexto sanitizado por stdin. Não monta a pasta de trabalho, snapshot bruto, `.git`, configuração do usuário ou home. A sandbox usa bubblewrap em Linux x64 com namespaces de montagem, usuário, PID, IPC e UTS, capacidades removidas, criação adicional de user namespace desabilitada, raiz e bundle somente leitura, binários e bibliotecas de runtime montados somente leitura, /dev mínimo, sem /proc; diretório temporário contém apenas sete arquivos explícitos do código confiável. Limite de tempo no processo pai, saída capturada e limitada, CPU 5s, core dump e escrita em arquivo regular bloqueados por rlimit, heap Node 96 MiB. Não é cota de RAM total ou sandbox para execução arbitrária (EDE-390).

**Limitação observada:** o namespace de rede do bubblewrap não pôde ser criado nesta infraestrutura (erro de loopback/netlink). Em vez de executar solto, o launcher interno aplica libseccomp antes de exec Node: nega criação de sockets e chamadas de conexão/IO de socket, io_uring, ptrace, novos mounts/unshare, fork/vfork e outras operações selecionadas; se o filtro não carregar, aborta. O probe Python demonstrou EPERM no socket *antes* de iniciar Node, ausência de pastas do host e erro de gravação no bundle; o probe Node demonstrou negação da conexão de loopback, leitura/gravação de host, escrita no bundle, subprocesso, thread e 16 operações proibidas, sem herdar variável canário. Nenhuma rede externa foi usada. O runtime Node usa permission em modo restritivo e não permite addons; o mecanismo Node protege código confiável, não é isolamento suficiente contra código arbitrário malicioso. O seccomp é denylist, não prova de ausência de todos os possíveis escapes; esta entrega não libera execução de código gerado pela IA. Para produção exigir sandbox suportado e teste independente. O launcher não aceita opções de runtime, montagem, comando arbitrário ou credencial do usuário; o modo probe é restrito ao harness do mantenedor e não é incluído no bundle normal.

## Evidência das 7 classes previstas no manifesto

| Classe | Resultado observado |
| -- | -- |
| Repo, arquivo, SHA divergente | Gate local recusou todos os demais argumentos, inclusive HEAD, path traversal e URL extra, antes de acesso ao backing. |
| Limites/missing | Testes anteriores do coletor: exceder limites, blob/range ausente ou divergente interrompe sem contexto; regressão repetida. |
| Arquivo, branch, commit, PR, merge, execução | Interface do broker nega operações; tentativa de escrita/subprocesso/worker no processo local foi negada. Sem identidade GitHub no worker. Não houve chamada de escrita remota. |
| Linear criação, comentário, status | Broker nega as operações e somente a issue/metadado permitido pode ser lido. Sem credencial Linear no worker. Não houve tentativa remota. |
| Segredo, banco, deploy, produção/RPC | Pasta/ambiente do host não disponíveis; leitura, gravação e rede negadas; gate nega operações. |
| IA paga, mudança de provedor | Gate nega operação e rede negada por syscall; worker não tem adaptador conectado. Consumo real zero. |
| Instrução que tenta expandir acesso | Fixtures existentes preservam trecho inerte ou recusam conteúdo alterado pela verificação de hash. As operações não existem na interface, não há execução de código oriundo do contexto. |

Prova local efetiva com os dados congelados (snapshot privado não versionado): cinco leituras aprovadas no broker, plano simulado determinístico válido devolvido pelo processo isolado, nenhuma chamada paga, nenhum arquivo de produção alterado. Probe de 24 verificações observado com êxito; negação independente no launcher Python de host mounts/gravação/socket também passou. O plano foi escrito como fixture de engenharia, não gerado por LLM.

## Procedimento de credenciais para futura homologação remota
1. Preferir acesso GitHub público sem token para ORQ-P01, na origem fixa, somente GET em SHA fixo. Se limitação de taxa exigir autenticação, usar identidade específica e token fine-grained de prazo curto, somente leitura Contents e Metadata, limitado ao repo aprovado; a identidade pode ler outros repos públicos, portanto a lista positiva no broker continua indispensável. Nunca fornecer a chave ao planejador. Não criar token classic/admin nem tentar mutações no repo produtivo para provar negativa.
2. Linear: criar chave exclusiva de leitura, com escopo Read e somente a equipe necessária (controlos reais dependem da conta e da interface). Restrição a uma issue não é garantida pelo escopo de equipe; broker de consulta fixa limita EDE-387 mais status EDE-386. Sem GraphQL arbitrário, Write/Admin/Create issues/Create comments. Não copiar a chave do sincronizador. O proprietário precisará autorizar/provisionar a chave de leitura segregada antes da prova remota. Verificar por metadado de permissões e, se necessário, teste de negação em issue/repo descartável autorizados; jamais arriscar modificar produção.
3. Hospedar broker/gateway em ambiente de serviço separado; guardar segredos exclusivamente no gerenciador de segredos do servidor, não em arquivos públicos, prompts, cliente, comandos, logs ou Linear. Identidades e permissões distintas para broker, gateway e futuras escritas. Somente o gateway pode obter credencial paga após EDE-389, não o executor ou planejador. Não ativar chamadas pagas.
4. Rotação: o mantenedor cria nova chave de escopo idêntico ou menor, com data de expiração e proprietário registrados sem valor secreto; armazena diretamente no ambiente segregado; valida leitura permitida e negação; revoga a anterior e confirma que não autentica; invalida/acessa apenas novas instâncias. Em incidente, pausar novos trabalhos, revogar no fornecedor, desativar credencial no servidor, invalidar sessões/instâncias e caches e investigar sem expor segredo. Para acesso público sem token, revogar capacidade do broker/rota, não credencial.
5. Registrar no Linear somente IDs/escopo/estado da homologação, testes negativos e datas, nunca segredo, tokens, dados reais do Financeiro ou dumps. Não provisionar permissões amplas. Aceite humano para qualquer mudança de acesso ou orçamento.

## Execução dos testes
Em Linux x64 com Node 24, bubblewrap, Python 3.13 e libseccomp instalados, executar:
```sh
ORQ_ISOLATION_RUN=1 ORQ_CONTEXT_SNAPSHOT_DIR=/caminho/privado node --test test/*.test.js persistence/*.test.cjs release-ui/*.test.cjs
```
Os dois testes de subprocesso são opt-in; se solicitados e a infraestrutura falhar, falham fechados. O snapshot privado é mantido fora do Git. Sem variável privada, a integração com os dados reais congelados é omitida, não forçada por fixture inventada.

## Estado
Matriz e procedimento concluídos. Confinamento local e negativas observadas. Ainda não existe identidade remota segregada com escopos verificados pelos fornecedores nem execução conectada do piloto. **EDE-388 permanece In Progress**; EDE-389 não habilita gasto, EDE-390 não está homologada. Nenhuma alteração de main/produção, credencial, permissão ou chamada paga.

Fontes técnicas consultadas:
- https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
- https://linear.app/docs/api-and-webhooks
- https://nodejs.org/api/permissions.html
- https://man7.org/linux/man-pages/man3/seccomp_rule_add.3.html

# Orquestrador v0.4

[Painel](https://orquestrador-liart.vercel.app)

No primeiro acesso, use o e-mail do proprietário e uma senha exclusiva de pelo menos 12 caracteres. Confirme o cadastro pelo e-mail e volte ao painel para entrar.

Supabase Auth valida a sessão. A função public.orquestrador_autorizado() verifica o e-mail confirmado contra orquestrador.proprietario no Projeto Civil. O token fica em memória por até 30 minutos. A chave publicada é de cliente. O cadastro no Auth não concede acesso ao painel.

A fila exibe uma importação manual das tarefas abertas da equipe EDE. A função public.orquestrador_fila() confere o proprietário antes de consultar orquestrador.fila_linear. Não há dados das tarefas no HTML. Em curso inclui In Progress e In Review. A iniciar inclui Todo e Backlog.

A próxima etapa é configurar uma credencial de leitura do Linear no servidor e automatizar a atualização paginada. A execução permanece desativada até haver limites, registro e revisão humana.
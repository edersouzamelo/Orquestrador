# Orquestrador v0.3

[Painel](https://orquestrador-liart.vercel.app)

No primeiro acesso, use o e-mail do proprietário e uma senha exclusiva de pelo menos 12 caracteres. Confirme o cadastro pelo e-mail e volte ao painel para entrar.

Supabase Auth valida a sessão. A função public.orquestrador_autorizado() verifica o e-mail confirmado contra orquestrador.proprietario no Projeto Civil. O token fica em memória por até 30 minutos. A chave publicada é de cliente. O cadastro no Auth não concede acesso ao painel.

A fila continua fictícia e está no HTML público. Cinco exemplos, dois elegíveis e três em espera. Nenhum agente é acionado.

## Próximas etapas

1. Validar o primeiro acesso real.
2. Consultar o Linear somente pelo servidor, validando o token e a autorização a cada pedido, com paginação e sem expor credenciais.
3. Registrar execuções, limites financeiros e revisão humana antes da integração com LLM.

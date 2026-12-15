# Orquestrador v0.8

[Painel](https://orquestrador-liart.vercel.app)

No primeiro acesso, use o e-mail do proprietário e uma senha exclusiva de pelo menos 12 caracteres. Confirme o cadastro pelo e-mail e volte ao painel para entrar.

Supabase Auth valida a sessão. A função public.orquestrador_autorizado() verifica o e-mail confirmado contra orquestrador.proprietario no Projeto Civil. O token fica em memória por até 30 minutos. A chave publicada é de cliente. O cadastro no Auth não concede acesso ao painel.

## Sincronização

Configure LINEAR_API_KEY como segredo de produção da Vercel com permissão exclusiva de leitura na equipe EDE e faça novo deploy. Nunca inclua a chave no cliente ou em commits. POST /api/linear valida a sessão do proprietário, pagina as issues e substitui a cópia em transação via orq_importar. Consulta ao entrar, a cada dez minutos com o painel visível e pelo botão Atualizar Linear. Na ausência da chave, mantém a última carga.

## Simulador

A função orq_sim persiste limites e histórico com controle de versão. Valores em centavos de dólar. Datas de Campo Grande. O simulador reserva virtualmente o máximo de tentativas que cabem no tempo e contabiliza só o consumo simulado. Uma operação por vez na aba. Histórico compartilhado, com exibição das últimas 30 entradas.

A classificação é sugerida pelo título e por etiquetas A1 a A4 quando disponíveis. A3 e A4 não entram na execução automática simulada. A confirmação de risco e dependências é manual. Não há cobrança, escrita no Linear, executor ou chamada de IA. A lógica no cliente serve apenas para simulação. Antes de permitir gastos reais, implementar autorização, reservas e limites no servidor e validar a integração com o provedor.

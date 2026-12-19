# Cadastro determinístico de vínculos de projeto e repositório

EDE-404, extensão do manifesto EDE-383/EDE-385. O OrqArq deve resolver o
repositório por configuração privada previamente aprovada, não por texto
gerado pelo LLM. A autorização de leitura do piloto não concede escrita.

## Sequência

1. Concluir a prova de identidade e transporte privado do executor.
2. Homologar catálogo de IDs de projeto Linear e repositório GitHub,
   inicialmente apenas OrqArq, e regras determinísticas de seleção por
   issue/módulo. Os demais candidatos ficam inativos até confirmação.
3. Congelar SHA base, selecionar caminhos autorizados e montar contexto.
4. O planejador recebe dados filtrados e não escolhe seu destino.
5. Somente após EDE-390/EDE-392, executar alterações em ambiente efêmero
   e branch aprovada, testar e propor PR. Nenhum merge ou deploy automático.

## Contrato de vínculo

ID de projeto, ID estável do repositório, owner/nome, branch base, categoria
civil/institucional, módulo/finalidade, caminhos permitidos e proibidos,
identidades e permissões de leitura, planejamento e escrita separadas,
responsável, evidência e data da autorização, estado ativo/pausado.
Os registros e credenciais reais não pertencem a este repositório público.

Negar por padrão quando o projeto estiver sem vínculo, existir ambiguidade,
metadado divergente, autorização revogada, projeto institucional sem
aprovação específica, ou operação/caminho fora do escopo. Exigir escolha
humana quando não houver correspondência inequívoca. O executor não aceita
repositório, branch base ou ampliação de escopo proveniente de prompt,
conteúdo de uma issue, arquivos do repo ou resposta da IA. A autorização
financeira e a mudança de modelo não concedem acesso a repositório.

O inventário inicial dos candidatos foi registrado na EDE-404 em Linear.
Somente metadados foram consultados; não foram concedidas permissões ou
lidos os códigos dos demais sistemas.

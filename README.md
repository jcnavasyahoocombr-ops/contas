
# Contas fixas e recorrentes

- Cadastre a conta uma vez, escolhendo tipo, valor (para contas fixas), vencimento, responsável, categoria e forma de pagamento.
- Contas fixas geram um lançamento mensal automaticamente, desde o mês de início. Contas variáveis só geram o lançamento depois que o valor daquele mês for informado.
- Os lançamentos recorrentes aparecem no resumo conforme a competência; compras no crédito seguem o ciclo do cartão.
- O mês pode ser selecionado para consultar e preencher os valores das contas variáveis.
- Encerrar uma recorrência interrompe os próximos meses sem apagar lançamentos já criados. Ao reativar, ela volta a partir do mês atual.
- As configurações ficam em `households/{householdId}/recurring_accounts`; os lançamentos mensais ficam junto às despesas, em `households/{householdId}/expenses`, e são compartilhados pelo espaço familiar.

## UTFPR Mobile

- A aba **UTFPR** abre `utfpr-mobile.html` como uma página independente, com navegação e aparência próprias.
- Para usar suas imagens, informe os caminhos relativos no objeto `IMAGENS` de `utfpr-mobile.html`. Os campos `logoCabecalho`, `brasao` e `logoRodape` aceitam o logo da universidade; `fotoAluno` recebe a foto da carteira, `fundo` recebe a imagem de fundo da tela e `logoApp` recebe o ícone exibido em “Sobre”. Exemplo: `"assets/logo-utfpr.png"`. Coloque os arquivos na pasta `assets` ao lado de `utfpr-mobile.html`.
- O botão de ampliar na carteira abre o código em tela cheia; **Girar código** muda sua orientação. O layout também se adapta quando o celular está na horizontal.

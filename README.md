
# Contas fixas e recorrentes

- Cadastre a conta uma vez, escolhendo tipo, valor (para contas fixas), vencimento, responsável, categoria e forma de pagamento.
- Contas fixas geram um lançamento mensal automaticamente, desde o mês de início. Contas variáveis só geram o lançamento depois que o valor daquele mês for informado.
- Os lançamentos recorrentes aparecem no resumo conforme a competência; compras no crédito seguem o ciclo do cartão.
- O mês pode ser selecionado para consultar e preencher os valores das contas variáveis.
- Encerrar uma recorrência interrompe os próximos meses sem apagar lançamentos já criados. Ao reativar, ela volta a partir do mês atual.
- As configurações ficam em `households/{householdId}/recurring_accounts`; os lançamentos mensais ficam junto às despesas, em `households/{householdId}/expenses`, e são compartilhados pelo espaço familiar.

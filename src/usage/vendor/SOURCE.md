# Vendored price table

- Upstream: https://raw.githubusercontent.com/BerriAI/litellm/b46056ff0383869458affcde44c960a1e1c0a36b/model_prices_and_context_window.json
- Upstream sha256: 268b491e971cdb3e9763c7057304a446b155f56fd928e0045e3026959999357c
- Trimmed to keys: input_cost_per_token, output_cost_per_token, cache_read_input_token_cost, cache_creation_input_token_cost, cache_creation_input_token_cost_above_1hr
- Models: 5375
- prices.json sha256: cfa26aa1141a71289799397cc06fa234a6418cac1d9e29a36255a4eac96051f7
- Refresh: `bun scripts/usage/vendor-prices.ts <commit> <sha256>`
- These are API list prices. Estimates from them are not bills.

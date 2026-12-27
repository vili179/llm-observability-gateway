-- The warehouse and the backend compute the cost independently. A difference means that the price
-- list changed after the calls were made, or that one of the two formulas is wrong.
select attempt_id, list_cost_usd, recorded_cost_usd
from {{ ref('fct_attempts') }}
where
  (list_cost_usd is null) != (recorded_cost_usd is null)
  or abs(list_cost_usd - recorded_cost_usd) > 1e-9

Protocol: rolling origin, 8 origins every 7 days over the last 56 days, horizon 7 days, 10 products, 181 days of data (2026-01-01 to 2026-06-30); missing days = 0 demand.

| Method                    |   MAE | MAE 95% CI   |   RMSE |   WAPE (%) |   MASE |   Bias |   7-day total MAE |   Under-forecast (% blocks) |   Avg shortfall (units/7d) |   Avg excess (units/7d) |
|:--------------------------|------:|:-------------|-------:|-----------:|-------:|-------:|------------------:|----------------------------:|---------------------------:|------------------------:|
| Chronos-2 (zero-shot)     |  1.31 | [1.00, 1.62] |   4.09 |      101.9 |   0.54 |  -1.25 |              8.91 |                        66.2 |                       8.83 |                    0.08 |
| Moving average (28 d)     |  2.25 | [1.96, 2.55] |   3.93 |      175.9 |   0.94 |   0.01 |              8.38 |                        40   |                       4.16 |                    4.23 |
| Moving average (7 d)      |  2.29 | [1.93, 2.67] |   4.11 |      178.9 |   0.95 |   0.06 |              9.72 |                        41.2 |                       4.64 |                    5.09 |
| Historical mean           |  2.34 | [2.10, 2.60] |   3.9  |      182.6 |   0.97 |   0.12 |              8.15 |                        37.5 |                       3.64 |                    4.51 |
| Naive (last value)        |  2.4  | [1.53, 3.39] |   6.12 |      187.3 |   0.96 |  -0.07 |             16.51 |                        62.5 |                       8.5  |                    8.01 |
| Seasonal naive (lag 7)    |  2.43 | [2.04, 2.82] |   5.56 |      189.4 |   1    |   0.06 |              9.72 |                        41.2 |                       4.64 |                    5.09 |
| Chronos-2 q0.9 (planning) |  5.27 | [4.77, 5.79] |   6.16 |      411   |   2.11 |   3.89 |             28.59 |                         6.2 |                       0.69 |                   27.9  |

Chronos-2 vs best baseline (Moving average (28 d)): MAE reduction 42.1% (positive = Chronos-2 better), lower error in 98.8% of 80 product-origin blocks.
Chronos-2 80% interval (q0.1-q0.9) empirical coverage: 81.8% (nominal 80%).

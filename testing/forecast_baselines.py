#!/usr/bin/env python3
"""
Forecast baseline comparison for the Intelligent Retail Analytics and
Inventory Optimization System.

Compares Chronos-2 (called exactly as in retail-analytics-backend/app.py)
against simple baselines using a rolling-origin evaluation.

INPUT  : daily sales CSV with columns  date, product_id, quantity
         (e.g. complete_daily_sales.csv - the file imported into the
          MongoDB 'forecast-history' collection). Extra columns are ignored.
OUTPUT : results/summary.csv, per_product_mae.csv, predictions.csv,
         results_table.md, results_table.tex

USAGE
  python forecast_baselines.py --csv complete_daily_sales.csv            # baselines only
  python forecast_baselines.py --csv complete_daily_sales.csv --chronos  # + Chronos-2
  python forecast_baselines.py --demo                                    # synthetic data, smoke test only

Requirements: numpy, pandas.  For --chronos also: torch, chronos-forecasting.
"""
import argparse, math, os, sys
import numpy as np
import pandas as pd


# ----------------------------------------------------------------- data
def load_daily(csv_path):
    df = pd.read_csv(csv_path)
    missing = {"date", "product_id", "quantity"} - set(df.columns)
    if missing:
        sys.exit(f"CSV is missing columns: {sorted(missing)}")
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    df = df.dropna(subset=["date"])
    df["product_id"] = df["product_id"].astype(str)
    df["quantity"] = pd.to_numeric(df["quantity"], errors="coerce").fillna(0.0)
    daily = df.groupby(["product_id", "date"], as_index=False)["quantity"].sum()
    full = pd.date_range(daily["date"].min(), daily["date"].max(), freq="D")
    series = {}
    for pid, g in daily.groupby("product_id"):
        # days with no sales row are treated as zero demand
        series[pid] = g.set_index("date")["quantity"].reindex(full, fill_value=0.0)
    return series, full


def make_demo_csv(path, seed=7):
    rng = np.random.default_rng(seed)
    days = pd.date_range("2026-01-01", "2026-06-30", freq="D")
    rows = []
    for pid in range(1, 11):
        base = rng.uniform(3, 15)
        weekly = rng.uniform(0.6, 1.6, size=7)
        for d in days:
            lam = base * weekly[d.dayofweek]
            rows.append((d.strftime("%Y-%m-%d"), pid, f"Product {pid}", "Demo", rng.poisson(lam)))
    pd.DataFrame(rows, columns=["date", "product_id", "product", "category", "quantity"]).to_csv(path, index=False)


# ------------------------------------------------------------ baselines
def f_naive(y, h):
    return np.repeat(y[-1], h)

def f_seasonal_naive(y, h, m=7):
    T = len(y)
    return np.array([y[T + i - m * (i // m + 1)] for i in range(h)], dtype=float)

def f_ma(w):
    def f(y, h):
        return np.repeat(y[-w:].mean(), h)
    return f

def f_mean(y, h):
    return np.repeat(y.mean(), h)

BASELINES = {
    "Naive (last value)": f_naive,
    "Seasonal naive (lag 7)": f_seasonal_naive,
    "Moving average (7 d)": f_ma(7),
    "Moving average (28 d)": f_ma(28),
    "Historical mean": f_mean,
}


# -------------------------------------------------------------- chronos
class Chronos:
    """Same call as get_chronos_pipeline() / forecast route in app.py."""
    def __init__(self):
        import torch
        from chronos import Chronos2Pipeline
        self.pipe = Chronos2Pipeline.from_pretrained(
            "amazon/chronos-2", device_map="cpu", torch_dtype=torch.float32)

    def forecast(self, dates, y, pid, h):
        ctx = pd.DataFrame({"item_id": str(pid), "timestamp": dates, "target": y})
        out = self.pipe.predict_df(
            ctx, prediction_length=h, quantile_levels=[0.1, 0.5, 0.9],
            id_column="item_id", timestamp_column="timestamp", target="target")
        out = out.sort_values("timestamp").head(h)
        col = lambda q: next(c for c in out.columns if str(c) in (q, q + "0"))
        return (out[col("0.5")].to_numpy(float),
                out[col("0.1")].to_numpy(float),
                out[col("0.9")].to_numpy(float))


# ------------------------------------------------------------ evaluation
def seasonal_scale(hist, m=7):
    d = np.abs(hist[m:] - hist[:-m])
    return d.mean() if len(d) else np.nan


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv")
    ap.add_argument("--demo", action="store_true")
    ap.add_argument("--horizon", type=int, default=7)
    ap.add_argument("--test-days", type=int, default=56, help="length of the evaluation window at the end of the data")
    ap.add_argument("--step", type=int, default=7, help="days between forecast origins")
    ap.add_argument("--min-history", type=int, default=28)
    ap.add_argument("--chronos", action="store_true")
    ap.add_argument("--out", default="results")
    ap.add_argument("--seed", type=int, default=42)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    np.random.seed(a.seed)

    if a.demo:
        a.csv = os.path.join(a.out, "demo_daily_sales.csv")
        make_demo_csv(a.csv)
        print("[demo] synthetic data written to", a.csv, "- results are NOT for the paper")
    if not a.csv:
        ap.error("provide --csv or --demo")

    series, full = load_daily(a.csv)
    n_days, n_prod = len(full), len(series)
    first_origin = max(n_days - a.test_days, a.min_history)
    origins = list(range(first_origin, n_days - a.horizon + 1, a.step))
    print(f"{n_prod} products, {n_days} days ({full[0].date()} to {full[-1].date()}), "
          f"{len(origins)} origins, horizon {a.horizon}")
    if not origins:
        sys.exit("No valid origins: reduce --min-history/--test-days or provide more data.")

    chronos = Chronos() if a.chronos else None
    methods = list(BASELINES) + (["Chronos-2 (zero-shot)", "Chronos-2 q0.9 (planning)"] if chronos else [])
    rows, cover = [], []
    for pid, s in series.items():
        y_all = s.to_numpy(float)
        for t in origins:
            hist, actual = y_all[:t], y_all[t:t + a.horizon]
            scale = seasonal_scale(hist)
            fc = {m: fn(hist, a.horizon) for m, fn in BASELINES.items()}
            if chronos:
                med, lo, hi = chronos.forecast(full[:t], hist, pid, a.horizon)
                fc["Chronos-2 (zero-shot)"] = np.maximum(0, np.round(med, 2))   # same post-processing as app.py
                fc["Chronos-2 q0.9 (planning)"] = np.maximum(0, np.round(hi, 2))  # upper quantile, for ordering
                cover.append(np.mean((actual >= lo) & (actual <= hi)))
            for m in methods:
                for k in range(a.horizon):
                    rows.append((m, pid, full[t].date(), k + 1, actual[k], fc[m][k], scale))
    P = pd.DataFrame(rows, columns=["method", "product_id", "origin", "step", "actual", "forecast", "scale"])
    P["err"] = P["forecast"] - P["actual"]
    P["abs"] = P["err"].abs()
    P.to_csv(os.path.join(a.out, "predictions.csv"), index=False)

    # one block = one (product, origin) pair; used for 7-day totals, CI and win rate
    blk = (P.groupby(["method", "product_id", "origin"])
             .agg(mae=("abs", "mean"), f_sum=("forecast", "sum"), a_sum=("actual", "sum"), scale=("scale", "first"))
             .reset_index())
    blk["sum_abs"] = (blk["f_sum"] - blk["a_sum"]).abs()
    blk["under"] = (blk["f_sum"] < blk["a_sum"]).astype(float)           # 7-day total below actual demand
    blk["shortfall"] = (blk["a_sum"] - blk["f_sum"]).clip(lower=0)       # units of unmet demand if ordered to forecast
    blk["excess"] = (blk["f_sum"] - blk["a_sum"]).clip(lower=0)          # units of overstock

    rng = np.random.default_rng(a.seed)
    def boot_ci(v, B=2000):
        v = np.asarray(v); idx = rng.integers(0, len(v), (B, len(v)))
        m = v[idx].mean(axis=1); return np.percentile(m, [2.5, 97.5])

    out = []
    for m in methods:
        p, b = P[P.method == m], blk[blk.method == m]
        sc = p["scale"].replace(0, np.nan)
        lo, hi = boot_ci(b["mae"])
        out.append({
            "Method": m,
            "MAE": p["abs"].mean(), "MAE 95% CI": f"[{lo:.2f}, {hi:.2f}]",
            "RMSE": math.sqrt((p["err"] ** 2).mean()),
            "WAPE (%)": 100 * p["abs"].sum() / max(p["actual"].sum(), 1e-9),
            "MASE": (p["abs"] / sc).mean(),
            "Bias": p["err"].mean(),
            "7-day total MAE": b["sum_abs"].mean(),
            "Under-forecast (% blocks)": 100 * b["under"].mean(),
            "Avg shortfall (units/7d)": b["shortfall"].mean(),
            "Avg excess (units/7d)": b["excess"].mean(),
        })
    S = pd.DataFrame(out).sort_values("MAE").reset_index(drop=True)
    S.to_csv(os.path.join(a.out, "summary.csv"), index=False)

    pp = (P.groupby(["product_id", "method"])["abs"].mean().unstack("method").round(3))
    pp.to_csv(os.path.join(a.out, "per_product_mae.csv"))

    # paired comparison: Chronos-2 vs best baseline over (product, origin) blocks
    extra = []
    if chronos:
        best = S[~S.Method.str.startswith("Chronos")].iloc[0]["Method"]  # best baseline by daily MAE
        c = blk[blk.method == "Chronos-2 (zero-shot)"].set_index(["product_id", "origin"])["mae"]
        b = blk[blk.method == best].set_index(["product_id", "origin"])["mae"]
        win = float((c < b).mean()); gain = 100 * (1 - c.mean() / b.mean())
        extra.append(f"Chronos-2 vs best baseline ({best}): MAE reduction {gain:.1f}% (positive = Chronos-2 better), "
                     f"lower error in {100*win:.1f}% of {len(c)} product-origin blocks.")
        extra.append(f"Chronos-2 80% interval (q0.1-q0.9) empirical coverage: {100*np.mean(cover):.1f}% (nominal 80%).")

    fmt = S.copy()
    for col in ["MAE", "RMSE", "MASE", "Bias", "7-day total MAE", "Avg shortfall (units/7d)", "Avg excess (units/7d)"]:
        fmt[col] = fmt[col].map(lambda x: f"{x:.2f}")
    fmt["WAPE (%)"] = fmt["WAPE (%)"].map(lambda x: f"{x:.1f}")
    fmt["Under-forecast (% blocks)"] = fmt["Under-forecast (% blocks)"].map(lambda x: f"{x:.1f}")
    try:
        md = fmt.to_markdown(index=False)
    except ImportError:          # 'tabulate' not installed
        md = fmt.to_string(index=False)
    protocol = (f"Protocol: rolling origin, {len(origins)} origins every {a.step} days over the last {a.test_days} days, "
                f"horizon {a.horizon} days, {n_prod} products, {n_days} days of data "
                f"({full[0].date()} to {full[-1].date()}); missing days = 0 demand.")
    open(os.path.join(a.out, "results_table.md"), "w", encoding="utf8").write(protocol + "\n\n" + md + "\n\n" + "\n".join(extra) + "\n")

    tex = ["\\begin{tabular}{lrrrrrr}", "\\hline", "Method & MAE & RMSE & MASE & 7-day total MAE & Under (\\%) & Shortfall \\\\", "\\hline"]
    for _, r in fmt.iterrows():
        tex.append(f"{r['Method']} & {r['MAE']} & {r['RMSE']} & {r['MASE']} & {r['7-day total MAE']} & {r['Under-forecast (% blocks)']} & {r['Avg shortfall (units/7d)']} \\\\")
    tex += ["\\hline", "\\end{tabular}"]
    open(os.path.join(a.out, "results_table.tex"), "w", encoding="utf8").write("\n".join(tex) + "\n")

    print("\n" + protocol + "\n"); print(md); print()
    for e in extra: print(e)
    print(f"\nFiles written to {a.out}/")


if __name__ == "__main__":
    main()

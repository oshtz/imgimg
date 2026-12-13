import { useEffect, useState } from "react";
import { formatMoney } from "../../library/recipe";
import { listModelPrices } from "../../tauri-api";
import type { ModelPrice } from "../../types";
import type { GenerationTarget } from "./targets";

export function useRunEstimate(targets: GenerationTarget[], total: number) {
  const [prices, setPrices] = useState<ModelPrice[]>([]);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void listModelPrices().then((rows) => { if (active) setPrices(rows); }).catch(() => {});
    };
    refresh();
    window.addEventListener("imgimg:prices-changed", refresh);
    return () => {
      active = false;
      window.removeEventListener("imgimg:prices-changed", refresh);
    };
  }, []);

  if (!targets.length || !total) return null;
  // The planner cycles through models within each row, including partial rows at the cap.
  let sum = 0;
  for (let i = 0; i < total; i++) {
    const target = targets[i % targets.length]!;
    const key = target.providerModelId || target.workflow.id;
    const price = prices.find((entry) => entry.modelKey === key);
    if (!price) return targets.length > 1 && prices.length ? "Incomplete pricing" : null;
    sum += price.usdPerRun;
  }
  return `≈ ${formatMoney(sum)}`;
}

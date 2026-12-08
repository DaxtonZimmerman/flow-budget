/* Recent, explainable monthly limits. These are choices, never bank balances. */
function flowMonthlyBudgetModel(
  snapshot,
  targetMonth,
  today = flowToday(),
  options = {},
) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(targetMonth) || !validPlanDate(today))
    throw new Error("Choose a valid month.");
  const planning = snapshot.flowPlanning || defaultFlowPlanning(),
    guide = { ...flowBudgetGuide(planning), ...options };
  const cutoff =
    targetMonth < today.slice(0, 7)
      ? addPlanDays(flowMonthBefore(targetMonth, -1) + "-01", -1)
      : today;
  const history = flowUniqueHistory(snapshot.transactions || [], cutoff);
  const through =
    history
      .map((t) => t.date)
      .sort()
      .at(-1) || cutoff;
  const from = addPlanDays(through, -29),
    sampleFrom = addPlanDays(through, -89);
  const recent = history.filter((t) => t.date >= from && t.date <= through),
    sample = history.filter((t) => t.date >= sampleFrom && t.date <= through);
  const baseline = flowSuggestedBudgets(sample, targetMonth, cutoff, {
    ...guide,
    planning,
    period: true,
  });
  const skipped = new Set(baseline.effectiveExcludedKeys),
    excludedRefunds = new Set(baseline.excludedRefundKeys);
  const coverageRows = (snapshot.transactions || []).filter(
    (t) => validPlanDate(t?.date) && t.date <= cutoff && t.status !== "pending",
  );
  const bankGroups = new Map();
  for (const t of coverageRows.filter((t) => t.source === "bank")) {
    const key = JSON.stringify([t.bankConnectionId, t.accountId]);
    if (!bankGroups.has(key) || t.date < bankGroups.get(key))
      bankGroups.set(key, t.date);
  }
  const activeGroups = new Set(
    recent
      .filter((t) => t.source === "bank")
      .map((t) => JSON.stringify([t.bankConnectionId, t.accountId])),
  );
  const coverageStart = activeGroups.size
    ? [...activeGroups]
        .map((k) => bankGroups.get(k))
        .sort()
        .at(-1)
    : coverageRows.map((t) => t.date).sort()[0] || through;
  const days = Math.min(
    30,
    Math.max(
      1,
      planDays(coverageStart > from ? coverageStart : from, through) + 1,
    ),
  );
  const stale = planDays(through, cutoff) > 14,
    complete = days === 30 && !stale;
  const totals = new Map(),
    counts = new Map(),
    purchases = [];
  const earlierTotals = [new Map(), new Map()];
  for (const t of sample) {
    if (t.type !== "Refund" && t.amount >= 0) continue;
    const key = flowTransactionKey(t),
      excluded = skipped.has(key) || excludedRefunds.has(key);
    const window = Math.floor(planDays(t.date, through) / 30);
    const windowStart = addPlanDays(through, -30 * (window + 1) + 1);
    for (const part of flowTransactionParts(t)) {
      if (part.income) continue;
      const category = part.category || "Other";
      const net = t.type === "Refund" ? -part.cents : part.cents;
      if (window > 0) {
        const accountStart = t.source === "bank"
          ? bankGroups.get(JSON.stringify([t.bankConnectionId, t.accountId]))
          : coverageStart;
        if (!excluded && coverageStart <= windowStart && accountStart <= windowStart) {
          const bucket = earlierTotals[window - 1];
          const entry = bucket.get(category) || { cents: 0, purchases: 0 };
          entry.cents += net;
          if (t.type !== "Refund") entry.purchases++;
          bucket.set(category, entry);
        }
        continue;
      }
      if (!totals.has(category)) totals.set(category, 0);
      if (!excluded)
        totals.set(category, totals.get(category) + net);
      if (t.type !== "Refund" && !excluded)
        counts.set(category, (counts.get(category) || 0) + 1);
      purchases.push({
        key,
        id: t.id,
        name: t.name || "Payment",
        date: t.date,
        category,
        cents: part.cents,
        refund: t.type === "Refund",
        excluded,
        automatic: baseline.automaticKeys.includes(key),
        split: Boolean(t.allocations?.length),
      });
    }
  }
  const saved =
    snapshot.budgetsByMonth?.[targetMonth] || snapshot.budgets || [];
  const examples = { Food: 10000, Transport: 5000, Shopping: 5000, Entertainment: 4000 };
  const categories = new Set([
    ...totals.keys(),
    ...saved.map((b) => b.category),
    ...flowFeatures(planning).categories.filter((c) => !c.archived).map((c) => c.name),
    ...Object.keys(examples),
    "Bills",
    "Other",
  ]);
  const rows = [...categories]
    .map((category) => {
      const observedCents = totals.get(category) || 0,
        uncategorized = category === "Other";
      const existingCents = saved.find((b) => b.category === category)?.limit;
      const canSuggest =
        complete && !uncategorized && (counts.get(category) || 0) > 0;
      const comparable = earlierTotals
        .map((bucket) => bucket.get(category))
        .filter((entry) => entry?.purchases >= 2 && entry.cents > 0)
        .map((entry) => entry.cents);
      // Round up to a usable $5 limit. Never annualise a few days of activity,
      // label a negative net refund as spending, or shrink essentials to fit pay.
      const suggestedCents = canSuggest
        ? Math.ceil(Math.max(0, observedCents > 0 && comparable.length
            ? flowMedian([observedCents, ...comparable])
            : observedCents) / 500) * 500
        : null;
      return {
        category,
        observedCents,
        suggestedCents,
        typical: canSuggest && observedCents > 0 && comparable.length > 0,
        exampleCents: !complete && !saved.length && Object.hasOwn(examples, category)
          ? examples[category]
          : null,
        canSuggest,
        uncategorized,
        existingCents:
          existingCents === undefined ? null : Math.round(existingCents * 100),
        purchaseCount: counts.get(category) || 0,
      };
    })
    .sort(
      (a, b) =>
        Number(a.uncategorized) - Number(b.uncategorized) ||
        b.observedCents - a.observedCents ||
        a.category.localeCompare(b.category),
    );
  return {
    from,
    through,
    days,
    complete,
    stale,
    coverageStart,
    rows,
    purchases: purchases.sort((a, b) => b.date.localeCompare(a.date)),
    incomeCents:
      baseline.hasIncome && !baseline.partial ? baseline.incomeCents : null,
    outlierCount: new Set(
      purchases.filter((p) => p.excluded && !p.refund).map((p) => p.key),
    ).size,
    otherCount: new Set(
      purchases
        .filter((p) => p.category === "Other" && !p.refund && !p.excluded)
        .map((p) => p.key),
    ).size,
    otherCents: Math.max(0, totals.get("Other") || 0),
    excludedKeys: [...guide.excludedKeys],
    includedKeys: [...guide.includedKeys],
  };
}
/* The category picker saves exactly what was selected, independent of income setup. */
function flowMonthlyBudgetDraft(snapshot, month, choices, guide = {}) {
  if (
    !choices.length ||
    choices.some((c) => !Number.isSafeInteger(c.cents) || c.cents <= 0)
  )
    throw new Error("Choose a category and enter a limit above zero.");
  const next = flowApplySuggestedBudgets(snapshot, month, choices);
  const selected = new Set(choices.map((c) => c.category));
  next.budgetsByMonth[month] = next.budgetsByMonth[month].filter((b) =>
    selected.has(b.category),
  );
  const planning = snapshot.flowPlanning || defaultFlowPlanning();
  next.flowPlanning = flowCopy(planning);
  const growth = flowEnableGrowth(next.flowPlanning);
  growth.version = 2;
  growth.budgetGuide = { ...flowBudgetGuide(planning), ...guide };
  if (!validFlowPlanning(next.flowPlanning))
    throw new Error("Check your saved budget settings.");
  const saved = growth.budgetGuide;
  const capacity =
    Number.isSafeInteger(saved.incomeCents) && saved.incomeCents > 0
      ? flowBudgetCapacity(
          next.budgetsByMonth[month],
          flowBudgetBillCosts(planning, snapshot.transactions || [], month),
          saved.incomeCents,
          saved.savingsCents || 0,
        )
      : null;
  return { snapshot: next, capacity };
}

import React, { useEffect, useMemo, useState } from "react";
import { Sheet, MoneyInput, MonthlyPayComparison, money } from "./components.jsx";
import { capture, saveWorkspace, parseMoney, owner } from "./workspace.js";
const asInput = (cents) => (cents == null ? "" : (cents / 100).toFixed(2));
const prettyDate = (s) =>
  new Date(s + "T12:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
export function MonthlyBuilder({ month, onClose }) {
  const [base, setBase] = useState(capture),
    [error, setError] = useState("");
  useEffect(() => {
    const refresh = () => {
      if (owner() !== base.owner) return onClose();
      const latest = capture();
      if (latest.stamp !== base.stamp || latest.day !== base.day)
        setBase(latest);
    };
    const events = [
      "flow-transaction-updated",
      "flow-planning-updated",
      "flow-cloud-ready",
      "flow-budgets-updated",
    ];
    events.forEach((e) => document.addEventListener(e, refresh));
    return () =>
      events.forEach((e) => document.removeEventListener(e, refresh));
  }, [base, onClose]);
  const planning = base.snapshot.flowPlanning || defaultFlowPlanning(),
    guide = flowBudgetGuide(planning);
  const [excluded, setExcluded] = useState(() => new Set(guide.excludedKeys)),
    [included, setIncluded] = useState(() => new Set(guide.includedKeys));
  const [edits, setEdits] = useState({}),
    [picks, setPicks] = useState({}),
    [purchaseCategory, setPurchaseCategory] = useState(null);
  const model = useMemo(
    () =>
      flowMonthlyBudgetModel(base.snapshot, month, base.day, {
        excludedKeys: [...excluded],
        includedKeys: [...included],
      }),
    [base, month, excluded, included],
  );
  const hasSavedLimits = model.rows.some((row) => row.existingCents !== null);
  const rows = model.rows.map((row) => {
    const starterPick =
      row.exampleCents !== null && ["Food", "Transport"].includes(row.category);
    const defaultPick = row.existingCents !== null ||
      (!hasSavedLimits && (row.suggestedCents > 0 || starterPick));
    return {
      ...row,
      defaultPick,
      value: Object.hasOwn(edits, row.category)
        ? edits[row.category]
        : asInput(row.existingCents ?? row.suggestedCents ?? row.exampleCents),
      picked: Object.hasOwn(picks, row.category) ? picks[row.category] : defaultPick,
    };
  }).sort((a, b) => Number(b.defaultPick) - Number(a.defaultPick));
  const categoriesWithPurchases = new Set(model.purchases.map((row) => row.category));
  const choices = rows
    .filter((r) => r.picked)
    .map((r) => ({ category: r.category, cents: parseMoney(r.value) }));
  const valid =
    choices.length > 0 && choices.every((c) => c.cents !== null && c.cents > 0);
  let preview = null,
    calculationError = "";
  if (valid)
    try {
      preview = flowMonthlyBudgetDraft(base.snapshot, month, choices, {
        excludedKeys: [...excluded],
        includedKeys: [...included],
      });
    } catch (e) {
      calculationError = e.message;
    }
  function save() {
    if (!preview) {
      setError(calculationError || "Choose a category and enter a limit above zero.");
      return;
    }
    try {
      saveWorkspace(preview.snapshot, base);
      onClose();
    } catch (e) {
      setError(e.message);
    }
  }
  function excludePurchase(key, checked) {
    const a = new Set(excluded),
      b = new Set(included);
    if (checked) {
      a.add(key);
      b.delete(key);
    } else {
      a.delete(key);
      b.add(key);
    }
    setExcluded(a);
    setIncluded(b);
    setError("");
  }
  const monthName = new Date(month + "-01T12:00:00").toLocaleDateString(
    "en-US",
    { month: "long", year: "numeric" },
  );
  return (
    <Sheet
      title={
        purchaseCategory
          ? purchaseCategory + " purchases"
          : hasSavedLimits ? "Edit monthly budget" : "Start a budget"
      }
      onClose={onClose}
      resetKey={purchaseCategory}
    >
      {purchaseCategory ? (
        <>
          <div className="rb-body">
            <button
              type="button"
              className="inline-link"
              onClick={() => setPurchaseCategory(null)}
            >
              ‹ Back to categories
            </button>
            <p className="rb-subtitle">
              {prettyDate(model.from)}–{prettyDate(model.through)} · One-offs
              stay out of suggestions.
            </p>
            <div className="rb-purchases">
              {model.purchases
                .filter((t) => t.category === purchaseCategory)
                .map((t, i) => (
                  <article key={t.key + ":" + i} className="rb-purchase">
                    <div>
                      <strong>{t.name}</strong>
                      <span>
                        {prettyDate(t.date)}
                        {t.refund ? " · Refund" : ""}
                        {t.split ? " · Split" : ""}
                      </span>
                    </div>
                    <strong>
                      {t.refund ? "−" : ""}
                      {money(t.cents)}
                    </strong>
                    {!t.refund && (
                      <label className="rb-oneoff">
                        <input
                          type="checkbox"
                          checked={t.excluded}
                          onChange={(e) =>
                            excludePurchase(t.key, e.target.checked)
                          }
                        />
                        {t.split ? "Whole purchase is one-off" : "One-off"}
                      </label>
                    )}
                    <button
                      type="button"
                      className="inline-link"
                      onClick={() => window.FlowTransactionDetails?.open(t.id)}
                    >
                      Edit category
                    </button>
                  </article>
                ))}
            </div>
          </div>
          <footer className="rb-footer">
            <button
              type="button"
              className="save-button"
              onClick={() => setPurchaseCategory(null)}
            >
              Done
            </button>
          </footer>
        </>
      ) : (
        <>
          <div className="rb-body">
            <p className="rb-eyebrow">{monthName}</p>
            <p className="rb-subtitle">
              Pick your categories. Adjust any suggested amount.
            </p>
            {!model.complete && (
              <p className="rb-history-period">
                {model.stale ? "Your recent spending is out of date." : "There’s too little history for personal suggestions."}
                {!hasSavedLimits && " Use the examples or set your own limits."}
              </p>
            )}
            <div className="rb-builder-rows">
              {rows.map((r) => (
                <section
                  key={r.category}
                  className={
                    "rb-builder-row" + (!r.picked ? " rb-not-selected" : "")
                  }
                >
                  <div className="rb-builder-row-head">
                    <label className="rb-pick">
                      <input
                        type="checkbox"
                        checked={r.picked}
                        onChange={(e) => {
                          setPicks({
                            ...picks,
                            [r.category]: e.target.checked,
                          });
                          setError("");
                        }}
                      />
                      <strong>{r.category}</strong>
                    </label>
                    {categoriesWithPurchases.has(r.category) && (
                      <button
                        type="button"
                        className="inline-link"
                        onClick={() => setPurchaseCategory(r.category)}
                        aria-label={"See " + r.category + " purchases"}
                      >
                        See purchases ›
                      </button>
                    )}
                  </div>
                  <p>
                    {r.existingCents !== null
                      ? "Your current monthly limit."
                      : r.suggestedCents > 0
                        ? money(r.suggestedCents) + (r.typical
                            ? " · based on typical spending"
                            : " · based on the latest 30 days")
                        : r.exampleCents !== null
                          ? money(r.exampleCents) + " · editable example"
                          : "Choose your monthly limit."}
                  </p>
                  {r.picked && (
                    <MoneyInput
                      label={r.category + " monthly limit"}
                      value={r.value}
                      onChange={(v) => {
                        setEdits({ ...edits, [r.category]: v });
                        setError("");
                      }}
                      placeholder="Choose an amount"
                    />
                  )}
                </section>
              ))}
            </div>
            <MonthlyPayComparison capacity={preview?.capacity} />
            {error && (
              <div className="rb-error" role="alert">
                <p>{error}</p>
                {/Refresh/.test(error) && (
                  <button className="inline-link" type="button" onClick={() => {
                    setBase(capture());
                    setError("");
                  }}>
                    Refresh amounts
                  </button>
                )}
              </div>
            )}
          </div>
          <footer className="rb-footer">
            <span>
              {choices.length} selected
              {valid && " · " + money(choices.reduce((sum, choice) => sum + choice.cents, 0))}
            </span>
            <button type="button" className="save-button" onClick={save}>
              Save budget
            </button>
          </footer>
        </>
      )}
    </Sheet>
  );
}

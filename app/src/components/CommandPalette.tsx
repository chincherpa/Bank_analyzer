import { useEffect, useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { getCategoryRules, getRecipientTransactionCounts } from "../lib/api";
import { formatCents } from "../lib/format";
import { parseQuery } from "../lib/palette";
import type { PaletteIntent } from "../lib/palette";

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  const { data: categoryRules = [] } = useQuery({
    queryKey: ["category-rules"],
    queryFn: getCategoryRules,
    enabled: open,
  });

  const { data: recipientCounts = {} } = useQuery({
    queryKey: ["recipient-transaction-counts"],
    queryFn: getRecipientTransactionCounts,
    enabled: open,
  });

  // Ctrl/Cmd+K to toggle
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setOpen(!open);
      }
      if (e.key === "Escape" && open) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open]);

  const handleSelect = (intent: PaletteIntent) => {
    setOpen(false);
    setInput("");

    switch (intent.type) {
      case "recipient":
        navigate(`/transactions?recipient=${encodeURIComponent(intent.name)}`);
        break;
      case "category0":
        navigate(`/transactions?category0=${encodeURIComponent(intent.value)}`);
        break;
      case "amount":
        const params = new URLSearchParams();
        // Intents carry cents; the URL carries euros with decimals so `=49.99` survives.
        if (intent.min !== undefined) params.set("min", (intent.min / 100).toFixed(2));
        if (intent.max !== undefined) params.set("max", (intent.max / 100).toFixed(2));
        navigate(`/transactions?${params.toString()}`);
        break;
      case "date":
        const dateParams = new URLSearchParams();
        if (intent.from) dateParams.set("from", intent.from);
        if (intent.to) dateParams.set("to", intent.to);
        navigate(`/transactions?${dateParams.toString()}`);
        break;
      case "view":
        navigate(intent.path);
        break;
    }
  };

  const intents = parseQuery(input);

  const suggestions = {
    recipients: recipientCounts
      ? Object.entries(recipientCounts)
          .filter(([name]) => name.toLowerCase().includes(input.toLowerCase()))
          .slice(0, 5)
          .map(([name, count]) => ({
            intent: { type: "recipient" as const, name, exact: true },
            label: `${name} (${count})`,
          }))
      : [],
    categories: categoryRules
      .filter((r) => r.category0.toLowerCase().includes(input.toLowerCase()))
      .slice(0, 5)
      .map((r) => ({
        intent: { type: "category0" as const, value: r.category0 },
        label: r.category0,
      })),
  };

  if (!open) return null;

  return (
    <>
      <div className="palette-overlay" onClick={() => setOpen(false)} />
      <div className="palette-container">
        <input
          ref={inputRef}
          type="text"
          placeholder="Empfänger, Kategorie, Betrag >500, Datum 2025-03..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          className="palette-input"
        />
        <div className="palette-results">
          {!input ? (
            <div className="palette-hint">
              <div className="hint-row">
                <code>&gt;500</code> – Großere Ausgaben
              </div>
              <div className="hint-row">
                <code>&lt;-100</code> – Kleine Ausgaben
              </div>
              <div className="hint-row">
                <code>2025-03</code> – Monat filtern
              </div>
              <div className="hint-row">
                <code>fixkosten</code> – Views
              </div>
            </div>
          ) : (
            <>
              {intents.map((intent, idx) => (
                <div
                  key={idx}
                  className="palette-result-item"
                  onClick={() => handleSelect(intent)}
                >
                  <span className="result-label">
                    {intent.type === "amount" &&
                      `Betrag: ${intent.min !== undefined ? formatCents(intent.min) : "−∞"} bis ${intent.max !== undefined ? formatCents(intent.max) : "∞"}`}
                    {intent.type === "category0" && `Kategorie: ${intent.value}`}
                    {intent.type === "date" && `Datum: ${intent.from} bis ${intent.to}`}
                    {intent.type === "recipient" && `Empfänger: ${intent.name}`}
                    {intent.type === "view" && `→ ${intent.label}`}
                  </span>
                </div>
              ))}
              {suggestions.recipients.length > 0 && (
                <div>
                  <div className="palette-group-label">Empfänger</div>
                  {suggestions.recipients.map(({ intent, label }, idx) => (
                    <div
                      key={idx}
                      className="palette-result-item"
                      onClick={() => handleSelect(intent)}
                    >
                      {label}
                    </div>
                  ))}
                </div>
              )}
              {suggestions.categories.length > 0 && (
                <div>
                  <div className="palette-group-label">Kategorien</div>
                  {suggestions.categories.map(({ intent, label }, idx) => (
                    <div
                      key={idx}
                      className="palette-result-item"
                      onClick={() => handleSelect(intent)}
                    >
                      {label}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

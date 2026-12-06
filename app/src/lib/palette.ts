export type PaletteIntent =
  | { type: "recipient"; name: string; exact: boolean }
  | { type: "category0"; value: string }
  | { type: "amount"; min?: number; max?: number }
  | { type: "date"; from?: string; to?: string }
  | { type: "view"; path: string; label: string };

export function parseQuery(input: string): PaletteIntent[] {
  const trimmed = input.trim();
  if (!trimmed) return [];

  const results: PaletteIntent[] = [];

  // Amount filters: >500, <-100, =49.99 (comma or period as decimal)
  const amountMatch = trimmed.match(/^([<>=]+)([-\d.,]+)$/);
  if (amountMatch) {
    const op = amountMatch[1];
    // Normalize: if last sep is followed by 1-2 digits, it's decimal; else remove all seps
    let valStr = amountMatch[2];
    const match = valStr.match(/^(.*)[.,](\d{1,2})$/);
    if (match) {
      valStr = match[1].replace(/[.,]/g, "") + "." + match[2];
    } else {
      valStr = valStr.replace(/[.,]/g, "");
    }
    const val = Math.round(parseFloat(valStr) * 100); // to cents

    if (op === ">") {
      results.push({ type: "amount", min: Math.ceil(val) });
    } else if (op === "<") {
      results.push({ type: "amount", max: Math.floor(val) });
    } else if (op === "=") {
      results.push({ type: "amount", min: Math.ceil(val), max: Math.floor(val) });
    }
    return results;
  }

  // Date filter: YYYY-MM-DD, YYYY-MM, YYYY
  const dateMatch = trimmed.match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/);
  if (dateMatch) {
    const year = dateMatch[1];
    const month = dateMatch[2];
    const day = dateMatch[3];

    if (month && day) {
      const date = `${year}-${month}-${day}`;
      results.push({ type: "date", from: date, to: date });
    } else if (month) {
      const from = `${year}-${month}-01`;
      const daysInMonth = new Date(parseInt(year), parseInt(month), 0).getDate();
      const to = `${year}-${month}-${daysInMonth}`;
      results.push({ type: "date", from, to });
    } else {
      const from = `${year}-01-01`;
      const to = `${year}-12-31`;
      results.push({ type: "date", from, to });
    }
    return results;
  }

  // Views: known keywords
  const views: Record<string, string> = {
    fixkosten: "/fixed",
    "fixed costs": "/fixed",
    import: "/import",
    sankey: "/sankey",
    "sankey-diagramm": "/sankey",
    trends: "/trends",
    "kategorie-trends": "/trends",
    budgets: "/budgets",
    recurring: "/recurring",
    duplicates: "/duplicates",
    categories: "/categories",
    kalender: "/calendar",
    calendar: "/calendar",
    heatmap: "/calendar",
    jahresrückblick: "/review",
    "year review": "/review",
    wrapped: "/review",
    wiederkehrend: "/recurring",
    duplikate: "/duplicates",
    kategorien: "/categories",
    transaktionen: "/transactions",
    dashboard: "/",
  };
  // Exact or prefix match only ("fix" → fixkosten). A substring match would
  // turn recipient names like "Import Export GmbH" into navigation.
  const needle = trimmed.toLowerCase();
  const viewKey = Object.keys(views).find((k) => k === needle || (needle.length >= 3 && k.startsWith(needle)));
  if (viewKey) {
    results.push({ type: "view", path: views[viewKey], label: viewKey });
    return results;
  }

  // Fallback: treat as recipient or category search
  // Prefix with / for recipient, # for category
  if (trimmed.startsWith("/")) {
    results.push({ type: "recipient", name: trimmed.slice(1), exact: false });
  } else if (trimmed.startsWith("#")) {
    results.push({ type: "category0", value: trimmed.slice(1) });
  } else {
    // Default to recipient search (fuzzy)
    results.push({ type: "recipient", name: trimmed, exact: false });
  }

  return results;
}

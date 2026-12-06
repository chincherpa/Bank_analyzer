import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { getTransactions } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { todayIso } from "../lib/timeframe";
import { delta, deltaColor, formatDelta } from "../lib/compare";
import { availableYears, buildYearReview, formatRate, formatRateDelta, type YearReview as Review } from "../lib/yearReview";

const MONTH_NAMES = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const MONTH_SHORT = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];

function monthName(yearMonth: string): string {
  return MONTH_NAMES[Number(yearMonth.slice(5, 7)) - 1];
}

function recipientHref(recipient: string): string {
  return `/recipient/${encodeURIComponent(recipient)}`;
}

function Headline({ label, cents, prev, favorable }: { label: string; cents: number; prev?: number; favorable: "up" | "down" }) {
  const d = prev === undefined ? null : delta(cents, prev);
  return (
    <div className="stat-tile">
      <div className="label">{label}</div>
      <div className="value">{formatCents(cents)}</div>
      {d && <div className="stat-delta" style={{ color: deltaColor(d.cents, favorable) }}>{formatDelta(d)} ggü. Vorjahr</div>}
    </div>
  );
}

function Story({ review }: { review: Review }) {
  const lines: string[] = [];
  const { totals, previous } = review;
  if (totals.savingsRate !== null) {
    lines.push(
      totals.netCents >= 0
        ? `Du hast ${formatRate(totals.savingsRate)} deiner Einnahmen behalten — ${formatCents(totals.netCents)}.`
        : `Du hast ${formatCents(-totals.netCents)} mehr ausgegeben als eingenommen.`,
    );
  }
  if (review.mostExpensiveMonth) {
    lines.push(`Teuerster Monat war der ${monthName(review.mostExpensiveMonth.yearMonth)} mit ${formatCents(review.mostExpensiveMonth.expenseCents)}.`);
  }
  if (review.topRecipients[0]) {
    lines.push(`Das meiste Geld ging an ${review.topRecipients[0].recipient} (${formatCents(review.topRecipients[0].totalCents)}).`);
  }
  if (review.mostFrequentRecipient && review.mostFrequentRecipient.count > 1) {
    lines.push(`Am häufigsten: ${review.mostFrequentRecipient.recipient} — ${review.mostFrequentRecipient.count}× gebucht.`);
  }
  if (review.biggestIncrease && previous) {
    lines.push(`Größter Anstieg: ${review.biggestIncrease.category} (+${formatCents(review.biggestIncrease.deltaCents)}).`);
  }
  if (review.newRecipients.count > 0) {
    lines.push(`${review.newRecipients.count} Empfänger tauchen zum ersten Mal auf.`);
  }
  return (
    <ul className="review-story">
      {lines.map((l) => <li key={l}>{l}</li>)}
    </ul>
  );
}

/** Jahresrückblick: "Wrapped" for one calendar year. */
export function YearReview() {
  const navigate = useNavigate();
  const today = todayIso();
  const { data: allTx, isLoading, error } = useQuery({
    queryKey: ["transactions", "all-for-year-review"],
    queryFn: () => getTransactions({}),
  });
  const years = useMemo(() => availableYears(allTx ?? []), [allTx]);
  const [year, setYear] = useState<number | null>(null);
  // Default to the last *complete* year when one exists — a running year's
  // review is less interesting until December.
  const currentYear = Number(today.slice(0, 4));
  const defaultYear = years.find((y) => y < currentYear) ?? years[0];
  const selectedYear = year ?? defaultYear;

  const review = useMemo(
    () => (allTx && selectedYear !== undefined ? buildYearReview(allTx, selectedYear, today) : null),
    [allTx, selectedYear, today],
  );

  if (error) return <div>Fehler: {String(error)}</div>;
  if (isLoading) return <div>Lade...</div>;
  if (!review) return <div className="hint">Noch keine Buchungen vorhanden.</div>;

  const { totals, previous } = review;
  const rateDelta = formatRateDelta(totals.savingsRate, previous?.savingsRate ?? null);
  const yearFrom = `${review.year}-01-01`;
  const yearTo = `${review.year}-12-31`;
  const maxCategory = review.categories[0]?.cents ?? 1;

  return (
    <div className="year-review">
      <div className="review-hero">
        <div>
          <div className="review-kicker">Jahresrückblick</div>
          <h1>{review.year}</h1>
          {review.year === currentYear && <div className="hint">bis {formatDate(today)} — {review.daysCovered} Tage</div>}
        </div>
        <select value={review.year} onChange={(e) => setYear(Number(e.target.value))}>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>

      <Story review={review} />

      <div className="stat-tiles">
        <Headline label="Einnahmen" cents={totals.incomeCents} prev={previous?.incomeCents} favorable="up" />
        <Headline label="Ausgaben" cents={totals.expenseCents} prev={previous?.expenseCents} favorable="down" />
        <div className="stat-tile">
          <div className="label">Sparquote</div>
          <div className="value">{formatRate(totals.savingsRate)}</div>
          {rateDelta && (
            <div className="stat-delta" style={{ color: deltaColor((totals.savingsRate ?? 0) - (previous?.savingsRate ?? 0), "up") }}>
              {rateDelta} ggü. Vorjahr
            </div>
          )}
        </div>
        <div className="stat-tile">
          <div className="label">Ø pro Tag ausgegeben</div>
          <div className="value">{formatCents(review.avgDailyExpenseCents)}</div>
          <div className="hint">{totals.txCount} Buchungen · Fixkosten-Anteil {formatRate(review.fixedShare)}</div>
        </div>
      </div>

      <h3>Monat für Monat</h3>
      <ResponsiveContainer width="100%" height={240}>
        <BarChart
          data={review.months.map((m) => ({ ...m, label: MONTH_SHORT[Number(m.yearMonth.slice(5, 7)) - 1] }))}
          margin={{ left: 12 }}
          onClick={(state) => {
            const idx = typeof state?.activeTooltipIndex === "number" ? state.activeTooltipIndex : Number(state?.activeTooltipIndex);
            const m = Number.isInteger(idx) ? review.months[idx] : undefined;
            if (m) {
              const [y, mo] = m.yearMonth.split("-").map(Number);
              const last = new Date(y, mo, 0).getDate();
              navigate(`/transactions?from=${m.yearMonth}-01&to=${m.yearMonth}-${String(last).padStart(2, "0")}`);
            }
          }}
        >
          <XAxis dataKey="label" stroke="#a8adb8" />
          <YAxis stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} width={90} />
          <Tooltip formatter={(v) => formatCents(Number(v))} />
          <Bar dataKey="incomeCents" fill="#68d391" name="Einnahmen" cursor="pointer" />
          <Bar dataKey="expenseCents" name="Ausgaben" cursor="pointer">
            {review.months.map((m) => (
              <Cell key={m.yearMonth} fill={m.yearMonth === review.mostExpensiveMonth?.yearMonth ? "#ff6b6b" : "#fc8181aa"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>

      <div className="review-grid">
        <section className="review-card">
          <h3>Top-Empfänger</h3>
          <ol className="review-rank">
            {review.topRecipients.map((r) => (
              <li key={r.recipient}>
                <Link to={recipientHref(r.recipient)}>{r.recipient}</Link>
                <span>{formatCents(r.totalCents)} <span className="hint">· {r.count}×</span></span>
              </li>
            ))}
          </ol>
        </section>

        <section className="review-card">
          <h3>Kategorien {previous && <span className="hint">vs. {review.year - 1}</span>}</h3>
          <div className="review-categories">
            {review.categories.filter((c) => c.cents > 0).slice(0, 10).map((c) => {
              const d = delta(c.cents, c.prevCents);
              return (
                <Link
                  key={c.category}
                  className="review-category"
                  to={`/transactions?category0=${encodeURIComponent(c.category)}&from=${yearFrom}&to=${yearTo}`}
                >
                  <div className="review-category-label">
                    <span>{c.category}</span>
                    <span>{formatCents(c.cents)}</span>
                  </div>
                  <div className="budget-progress-track">
                    <div className="budget-progress-fill" style={{ width: `${(c.cents / maxCategory) * 100}%`, background: "#5b8def" }} />
                  </div>
                  {previous && (
                    <div className="hint" style={{ color: deltaColor(d.cents, "down") }}>{formatDelta(d)}</div>
                  )}
                </Link>
              );
            })}
          </div>
        </section>

        <section className="review-card">
          <h3>Highlights</h3>
          <dl className="review-facts">
            {review.largestExpense && (
              <>
                <dt>Größte Ausgabe</dt>
                <dd>
                  {formatCents(review.largestExpense.cents)} an{" "}
                  <Link to={recipientHref(review.largestExpense.recipient)}>{review.largestExpense.recipient}</Link>
                  <span className="hint"> · {formatDate(review.largestExpense.day)}</span>
                </dd>
              </>
            )}
            {review.largestIncome && (
              <>
                <dt>Größte Einnahme</dt>
                <dd>
                  {formatCents(review.largestIncome.cents)} von {review.largestIncome.recipient}
                  <span className="hint"> · {formatDate(review.largestIncome.day)}</span>
                </dd>
              </>
            )}
            {review.cheapestMonth && (
              <>
                <dt>Sparsamster Monat</dt>
                <dd>{monthName(review.cheapestMonth.yearMonth)} · {formatCents(review.cheapestMonth.expenseCents)}</dd>
              </>
            )}
            {review.biggestIncrease && (
              <>
                <dt>Stärkster Anstieg</dt>
                <dd>{review.biggestIncrease.category} <span style={{ color: "#fc8181" }}>+{formatCents(review.biggestIncrease.deltaCents)}</span></dd>
              </>
            )}
            {review.biggestDecrease && (
              <>
                <dt>Stärkster Rückgang</dt>
                <dd>{review.biggestDecrease.category} <span style={{ color: "#68d391" }}>{formatCents(review.biggestDecrease.deltaCents)}</span></dd>
              </>
            )}
          </dl>
        </section>

        <section className="review-card">
          <h3>Neu dabei <span className="hint">{review.newRecipients.count} Empfänger</span></h3>
          {review.newRecipients.top.length === 0 && <p className="hint">Keine neuen Empfänger mit Ausgaben.</p>}
          <ol className="review-rank">
            {review.newRecipients.top.map((r) => (
              <li key={r.recipient}>
                <Link to={recipientHref(r.recipient)}>{r.recipient}</Link>
                <span>{formatCents(r.totalCents)}</span>
              </li>
            ))}
          </ol>
          {review.goneRecipients.length > 0 && (
            <>
              <h3 style={{ marginTop: "1.25rem" }}>Nicht mehr dabei</h3>
              <p className="hint">Im Vorjahr regelmäßig, dieses Jahr keine Buchung — gekündigt?</p>
              <ol className="review-rank">
                {review.goneRecipients.map((r) => (
                  <li key={r.recipient}>
                    <Link to={recipientHref(r.recipient)}>{r.recipient}</Link>
                    <span className="hint">{r.count}× · {formatCents(r.totalCents)} im Vorjahr</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

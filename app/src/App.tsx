import { useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, NavLink } from "react-router-dom";
import { QueryClient, QueryClientProvider, useQueryClient, useQuery } from "@tanstack/react-query";
import { initDb, getReviewCount } from "./lib/api";
import { Dashboard } from "./views/Dashboard";
import { Transactions } from "./views/Transactions";
import { CategoryTrends } from "./views/CategoryTrends";
import { Recurring } from "./views/Recurring";
import { Import } from "./views/Import";
import { CategoryManagement } from "./views/CategoryManagement";
import { SankeyDiagram } from "./views/SankeyDiagram";
import { DuplicateFinder } from "./views/DuplicateFinder";
import { FixedCosts } from "./views/FixedCosts";
import { Budgets } from "./views/Budgets";
import { RecipientProfile } from "./views/RecipientProfile";
import { Calendar } from "./views/Calendar";
import { YearReview } from "./views/YearReview";
import { CommandPalette } from "./components/CommandPalette";
import "./App.css";

const queryClient = new QueryClient();

function Nav() {
  const queryClient = useQueryClient();
  const [reloading, setReloading] = useState(false);
  const { data: reviewCount = 0 } = useQuery({
    queryKey: ["review-count"],
    queryFn: getReviewCount,
  });

  // The count derives from transactions + category rules; refresh it whenever
  // any view invalidates either, instead of wiring it into every mutation site.
  useEffect(() => {
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "invalidate") return;
      const key = event.query.queryKey[0];
      if (key === "transactions" || key === "category-rules") {
        queryClient.invalidateQueries({ queryKey: ["review-count"] });
      }
    });
  }, [queryClient]);

  const handleReload = async () => {
    setReloading(true);
    try {
      await initDb();
      await queryClient.invalidateQueries();
    } finally {
      setReloading(false);
    }
  };

  return (
    <nav className="app-nav">
      <NavLink to="/" end>Dashboard</NavLink>
      <NavLink to="/transactions" className="nav-link-badge">
        Transaktionen
        {reviewCount > 0 && <span className="badge">{reviewCount}</span>}
      </NavLink>
      <NavLink to="/sankey">Sankey-Diagramm</NavLink>
      <NavLink to="/trends">Kategorie-Trends</NavLink>
      <NavLink to="/calendar">Kalender</NavLink>
      <NavLink to="/review">Jahresrückblick</NavLink>
      <NavLink to="/fixed">Fixkosten</NavLink>
      <NavLink to="/budgets">Budgets</NavLink>
      <NavLink to="/recurring">Wiederkehrend</NavLink>
      <NavLink to="/duplicates">Duplikate finden</NavLink>
      <NavLink to="/categories">Kategorien</NavLink>
      <NavLink to="/import">Import</NavLink>
      <button className="app-nav-reload" onClick={handleReload} disabled={reloading}>
        {reloading ? "Lädt..." : "DB neu laden"}
      </button>
    </nav>
  );
}

function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    initDb()
      .then(() => setReady(true))
      .catch((e) => setError(String(e)));
  }, []);

  if (error) {
    return <div className="app-error">Fehler beim Start: {error}</div>;
  }
  if (!ready) {
    return <div className="app-loading">Lade Datenbank...</div>;
  }

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <CommandPalette />
        <div className="app-shell">
          <Nav />
          <main className="app-main">
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/transactions" element={<Transactions />} />
              <Route path="/trends" element={<CategoryTrends />} />
              <Route path="/sankey" element={<SankeyDiagram />} />
              <Route path="/recurring" element={<Recurring />} />
              <Route path="/fixed" element={<FixedCosts />} />
              <Route path="/budgets" element={<Budgets />} />
              <Route path="/import" element={<Import />} />
              <Route path="/categories" element={<CategoryManagement />} />
              <Route path="/duplicates" element={<DuplicateFinder />} />
              <Route path="/recipient/:name" element={<RecipientProfile />} />
              <Route path="/calendar" element={<Calendar />} />
              <Route path="/review" element={<YearReview />} />
            </Routes>
          </main>
        </div>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;

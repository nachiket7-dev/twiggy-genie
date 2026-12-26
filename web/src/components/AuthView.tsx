"use client";

import { useState, type FormEvent } from "react";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Pune", "Chennai"];
const ALLERGENS = ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"];

export function AuthView({
  notice,
  mcpUrl,
  onAuthenticated,
}: {
  notice: string | null;
  mcpUrl: string | null;
  onAuthenticated: () => void;
}) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [diet, setDiet] = useState<"veg" | "jain" | "eggetarian" | "nonveg">("veg");
  const [city, setCity] = useState("Bengaluru");
  const [budget, setBudget] = useState(500);
  const [allergens, setAllergens] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const toggleAllergen = (a: string) => {
    setAllergens(prev => (prev.includes(a) ? prev.filter(x => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const payload =
        mode === "login"
          ? { email, password }
          : { email, password, profile: { diet, city, budget: Number(budget), allergens } };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error ?? "Authentication failed");
        return;
      }
      onAuthenticated();
    } catch {
      setError("Network error. Is the Twiggy server running?");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="auth-page">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-dot">G</span>
          <span>Twiggy Genie</span>
        </div>
        <p style={{ color: "var(--muted)", fontSize: "0.9rem", margin: "8px 0 0" }}>
          Your dietary-safe AI food ordering assistant powered by Twiggy MCP.
        </p>

        <div className="auth-tabs">
          <button
            type="button"
            className={`auth-tab ${mode === "login" ? "active" : ""}`}
            onClick={() => {
              setMode("login");
              setError(null);
            }}
          >
            Log in
          </button>
          <button
            type="button"
            className={`auth-tab ${mode === "signup" ? "active" : ""}`}
            onClick={() => {
              setMode("signup");
              setError(null);
            }}
          >
            Sign up
          </button>
        </div>

        {notice && !error && <div className="alert alert-warn">{notice}</div>}
        {error && <div className="alert alert-err">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              required
              minLength={mode === "signup" ? 8 : 1}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder={mode === "signup" ? "At least 8 characters" : "Your password"}
            />
          </div>

          {mode === "signup" && (
            <>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="city">City</label>
                  <select id="city" value={city} onChange={e => setCity(e.target.value)}>
                    {CITIES.map(c => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="budget">Budget (₹)</label>
                  <input
                    id="budget"
                    type="number"
                    min={50}
                    max={50000}
                    required
                    value={budget}
                    onChange={e => setBudget(Number(e.target.value))}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="diet">Diet</label>
                <select
                  id="diet"
                  value={diet}
                  onChange={e => setDiet(e.target.value as typeof diet)}
                >
                  <option value="veg">Vegetarian</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-veg</option>
                </select>
              </div>

              <div className="field">
                <label>Allergens to avoid</label>
                <div className="chips">
                  {ALLERGENS.map(a => (
                    <button
                      type="button"
                      key={a}
                      className={`chip ${allergens.includes(a) ? "selected" : ""}`}
                      onClick={() => toggleAllergen(a)}
                    >
                      {a.replace("_", " ")}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          <button type="submit" className="btn btn-primary btn-full" disabled={loading}>
            {loading ? "Please wait..." : mode === "login" ? "Log in" : "Create account"}
          </button>
        </form>

        {mcpUrl && (
          <p className="auth-note">
            MCP server: <code>{mcpUrl}</code>
          </p>
        )}
      </div>
    </main>
  );
}

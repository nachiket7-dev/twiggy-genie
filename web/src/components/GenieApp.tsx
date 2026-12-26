"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { AuthView } from "./AuthView";

type Profile = {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  city: string;
  budget?: number;
};

type CartItem = {
  dish_id: string;
  name: string;
  qty: number;
  price: number;
  restaurant_id: string;
};

type Cart = { items: CartItem[]; total: number };

type PreviewResult = {
  items: CartItem[];
  total: number;
  eta_min: number;
  over_budget: boolean;
  confirmation_id: string | null;
  message: string;
};

type PlacedOrder = {
  order_id: string;
  status: string;
  total: number;
  eta_min?: number;
};

type ToolPart = {
  type: string;
  toolCallId?: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

const SUGGESTIONS = [
  "I want something spicy under ₹300",
  "Find me dinner",
  "Show top-rated South Indian dishes",
  "What's in my cart?",
];

function isPreviewResult(v: unknown): v is PreviewResult {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return Array.isArray(o.items) && typeof o.total === "number" && "confirmation_id" in o;
}

function toolDisplayName(part: ToolPart): string {
  if (part.toolName) return part.toolName;
  if (part.type.startsWith("tool-")) return part.type.slice(5);
  return "tool";
}

/** Shows **bold** from the model as bold text. React escapes the rest, so no HTML can get through. */
function RichText({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/g).map((s, i) => (i % 2 ? <strong key={i}>{s}</strong> : s))}</>;
}

/** API routes answer errors as {"error": "..."}; useChat exposes that body as the raw message. */
function errorText(e: Error): string {
  try {
    return (JSON.parse(e.message) as { error?: string }).error ?? e.message;
  } catch {
    return e.message;
  }
}

function isToolPart(part: unknown): part is ToolPart {
  if (!part || typeof part !== "object") return false;
  const t = (part as { type?: unknown }).type;
  return typeof t === "string" && (t === "dynamic-tool" || t.startsWith("tool-"));
}

function ConfirmCard({
  preview,
  busy,
  onApproveHighValue,
  onPlaceOrder,
  placed,
  disabled,
}: {
  preview: PreviewResult;
  busy: boolean;
  disabled: boolean;
  placed: boolean;
  onApproveHighValue: () => void;
  onPlaceOrder: (confirmationId: string) => void;
}) {
  const needsHighValue = preview.confirmation_id === null;
  return (
    <div className={`confirm-card ${needsHighValue ? "high-value" : "ready"}`}>
      <div className="confirm-head">
        <span>{needsHighValue ? "High-value approval required" : "Ready to place order"}</span>
        <span>₹{preview.total}</span>
      </div>
      <div className="confirm-items">
        {preview.items.map(i => (
          <div className="confirm-item" key={i.dish_id}>
            <span>
              {i.qty}× {i.name}
            </span>
            <span>₹{i.qty * i.price}</span>
          </div>
        ))}
      </div>
      <div className="confirm-meta">
        <span>ETA ~{preview.eta_min} min</span>
        {preview.over_budget && <span style={{ color: "var(--warn)", fontWeight: 700 }}>Over budget</span>}
      </div>
      {placed ? (
        <div className="alert alert-ok" style={{ margin: 0 }}>
          Order placed via confirm button.
        </div>
      ) : needsHighValue ? (
        <button
          type="button"
          className="btn btn-warn"
          disabled={busy || disabled}
          onClick={onApproveHighValue}
        >
          {busy ? "Approving..." : `Approve High-Value Order (₹${preview.total})`}
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-ok"
          disabled={busy || disabled}
          onClick={() => preview.confirmation_id && onPlaceOrder(preview.confirmation_id)}
        >
          {busy ? "Placing order..." : `Confirm & Place Order (₹${preview.total})`}
        </button>
      )}
    </div>
  );
}

function ChatWorkspace({
  profile,
  onLogout,
  onExpired,
}: {
  profile: Profile;
  onLogout: () => void;
  onExpired: () => void;
}) {
  /** Any 401 means the session is gone, so go back to the sign-in page instead of failing on every message. */
  const sessionFetch = useCallback<typeof fetch>(async (url, init) => {
    const res = await fetch(url, init);
    if (res.status === 401) onExpired();
    return res;
  }, [onExpired]);

  const [input, setInput] = useState("");
  const [cart, setCart] = useState<Cart>({ items: [], total: 0 });
  const [cartError, setCartError] = useState<string | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [manualPreview, setManualPreview] = useState<PreviewResult | null>(null);
  const [placedOrder, setPlacedOrder] = useState<PlacedOrder | null>(null);
  const [placedIds, setPlacedIds] = useState<Set<string>>(() => new Set());
  const [approvedKeys, setApprovedKeys] = useState<Set<string>>(() => new Set());
  const endRef = useRef<HTMLDivElement>(null);

  const refreshCart = useCallback(async () => {
    try {
      const res = await sessionFetch("/api/cart", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as Cart;
      setCart(data);
    } catch {
      // ignore transient refresh failure
    }
  }, [sessionFetch]);

  useEffect(() => {
    void refreshCart();
  }, [refreshCart]);

  const { messages, sendMessage, status, error, setMessages } = useChat<UIMessage>({
    transport: new DefaultChatTransport({ api: "/api/chat", fetch: sessionFetch }),
    onFinish: () => {
      void refreshCart();
    },
  });

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, status]);

  // If the model fails after its order card is confirmed, the order still stands, so its error would only mislead.
  const orderJustPlaced = messages.at(-1)?.id.startsWith("order-") ?? false;

  const orderId = placedOrder?.order_id;
  const orderDone = placedOrder?.status === "DELIVERED" || placedOrder?.status === "CANCELLED";
  useEffect(() => {
    if (!orderId || orderDone) return;
    const timer = setInterval(async () => {
      try {
        const res = await sessionFetch(`/api/orders/${orderId}`, { cache: "no-store" });
        if (!res.ok) return;
        const { status: next } = (await res.json()) as PlacedOrder;
        setPlacedOrder(prev => (prev?.order_id === orderId ? { ...prev, status: next } : prev));
      } catch {
        // try again on the next tick
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [orderId, orderDone, sessionFetch]);

  const isBusy = status === "submitted" || status === "streaming";

  const handleSend = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isBusy) return;
    setInput("");
    setConfirmError(null);
    setManualPreview(null);
    await sendMessage({ text: trimmed });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await handleSend(input);
  };

  const updateCartItem = async (dish_id: string, qty: number) => {
    setCartError(null);
    setManualPreview(null);
    try {
      const res = await sessionFetch("/api/cart", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dish_id, qty }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCartError(data?.error ?? "Could not update cart");
        return;
      }
      setCart(data);
    } catch {
      setCartError("Failed to update cart");
    }
  };

  const callConfirmEndpoint = async (
    payload:
      | { action: "preview_order" }
      | { action: "confirm_high_value" }
      | { action: "place_order"; confirmation_id: string },
    sourceKey?: string,
  ) => {
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      const res = await sessionFetch("/api/confirm", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-genie-confirm": "button",
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data?.cart) setCart(data.cart);
      if (!res.ok) {
        setConfirmError(data?.error ?? "Confirmation failed");
        return;
      }

      if (payload.action === "place_order") {
        const order = data.result as PlacedOrder;
        setPlacedOrder(order);
        // Puts the order id into the chat history, so "track it" and "cancel it" work.
        setMessages(prev => [
          ...prev,
          {
            id: `order-${order.order_id}`,
            role: "assistant",
            parts: [{ type: "text", text: `Order placed: ₹${order.total}, about ${order.eta_min} minutes. Order id: ${order.order_id}` }],
          },
        ]);
        setPlacedIds(prev => new Set(prev).add(payload.confirmation_id));
        setManualPreview(null);
      } else if (payload.action === "confirm_high_value") {
        if (sourceKey) setApprovedKeys(prev => new Set(prev).add(sourceKey));
        setManualPreview(data.result as PreviewResult);
      } else {
        setManualPreview(data.result as PreviewResult);
      }
    } catch {
      setConfirmError("Network error while confirming order");
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    setMessages([]);
    onLogout();
  };

  // Only the newest preview can be confirmed. Placing an order, or a newer preview, retires older cards.
  let activePreview: string | null = null;
  for (const m of messages) {
    if (m.id.startsWith("order-")) activePreview = null;
    m.parts.forEach((part, idx) => {
      if (isToolPart(part) && toolDisplayName(part) === "preview_order" && isPreviewResult(part.output)) {
        activePreview = part.toolCallId ?? `${m.id}-${idx}`;
      }
    });
  }

  const budget = profile.budget;
  const budgetPct = budget ? Math.min(100, Math.round((cart.total / budget) * 100)) : 0;
  const overBudget = budget != null && cart.total > budget;

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot">G</span>
          <span>Twiggy Genie</span>
        </div>
        <div className="profile-pills">
          <span className="pill">{profile.city}</span>
          <span className="pill pill-accent">{profile.diet}</span>
          {profile.allergens.length > 0 && (
            <span className="pill">No {profile.allergens.join(", ")}</span>
          )}
          {budget != null && <span className="pill">Budget ₹{budget}</span>}
          <button type="button" className="btn btn-ghost" style={{ padding: "6px 12px", fontSize: "0.82rem" }} onClick={handleLogout}>
            Log out
          </button>
        </div>
      </header>

      <div className="workspace">
        <section className="chat-pane">
          <div className="messages">
            {messages.length === 0 && (
              <div className="empty-state">
                <h2>What are you craving?</h2>
                <p>
                  Genie uses only your Twiggy MCP tools and respects your diet and allergens automatically. Orders only go through after you click Confirm.
                </p>
                <div className="suggestions">
                  {SUGGESTIONS.map(s => (
                    <button key={s} type="button" className="chip" onClick={() => void handleSend(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map(m => (
              <div key={m.id} className={`msg msg-${m.role}`}>
                {m.parts.map((part, idx) => {
                  if (part.type === "text") {
                    if (!part.text) return null;
                    return (
                      <div key={idx} className="bubble">
                        <RichText text={part.text} />
                      </div>
                    );
                  }

                  if (isToolPart(part)) {
                    const name = toolDisplayName(part);
                    const refused = Boolean(part.output && typeof part.output === "object" && "error" in part.output);
                    const hasError = part.state === "output-error" || Boolean(part.errorText) || refused;
                    const done = part.state === "output-available";
                    const key = part.toolCallId ?? `${m.id}-${idx}`;
                    const previewData =
                      name === "preview_order" && done && isPreviewResult(part.output)
                        ? part.output
                        : null;

                    return (
                      <div key={key} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <details className="tool-card">
                          <summary>
                            <span className="tool-name">{name}</span>
                            <span
                              className={`tool-badge ${
                                hasError ? "badge-err" : done ? "badge-ok" : "badge-run"
                              }`}
                            >
                              {refused ? "refused" : hasError ? "error" : done ? "done" : "running"}
                            </span>
                          </summary>
                          <div className="tool-body">
                            {part.input !== undefined && (
                              <div>
                                <div style={{ fontWeight: 600, marginBottom: 4, color: "var(--muted)" }}>Input</div>
                                <pre className="mono">{JSON.stringify(part.input, null, 2)}</pre>
                              </div>
                            )}
                            {(part.output !== undefined || part.errorText) && (
                              <div>
                                <div style={{ fontWeight: 600, marginBottom: 4, color: "var(--muted)" }}>
                                  {hasError ? "Error" : "Output"}
                                </div>
                                <pre className="mono">
                                  {part.errorText ?? JSON.stringify(part.output, null, 2)}
                                </pre>
                              </div>
                            )}
                          </div>
                        </details>

                        {previewData && (
                          <ConfirmCard
                            preview={previewData}
                            busy={confirmBusy}
                            disabled={
                              key !== activePreview ||
                              (previewData.confirmation_id === null && approvedKeys.has(key))
                            }
                            placed={
                              previewData.confirmation_id !== null &&
                              placedIds.has(previewData.confirmation_id)
                            }
                            onApproveHighValue={() =>
                              void callConfirmEndpoint({ action: "confirm_high_value" }, key)
                            }
                            onPlaceOrder={confirmation_id =>
                              void callConfirmEndpoint({ action: "place_order", confirmation_id })
                            }
                          />
                        )}
                      </div>
                    );
                  }

                  return null;
                })}
              </div>
            ))}

            {manualPreview && (
              <div className="msg msg-assistant">
                <ConfirmCard
                  preview={manualPreview}
                  busy={confirmBusy}
                  disabled={false}
                  placed={
                    manualPreview.confirmation_id !== null &&
                    placedIds.has(manualPreview.confirmation_id)
                  }
                  onApproveHighValue={() =>
                    void callConfirmEndpoint({ action: "confirm_high_value" })
                  }
                  onPlaceOrder={confirmation_id =>
                    void callConfirmEndpoint({ action: "place_order", confirmation_id })
                  }
                />
              </div>
            )}

            {error && !orderJustPlaced && <div className="alert alert-err">{errorText(error)}</div>}
            {confirmError && <div className="alert alert-err">{confirmError}</div>}
            <div ref={endRef} />
          </div>

          <div className="composer">
            <form className="composer-form" onSubmit={handleSubmit}>
              <input
                className="composer-input"
                value={input}
                onChange={e => setInput(e.target.value)}
                placeholder='Ask Genie… e.g. "something mild under ₹300" or "make it two"'
                disabled={isBusy}
              />
              <button type="submit" className="btn btn-primary" disabled={isBusy || !input.trim()}>
                {isBusy ? "Thinking…" : "Send"}
              </button>
            </form>
          </div>
        </section>

        <aside className="cart-pane">
          <div className="cart-title">
            <h3 style={{ margin: 0 }}>Live Cart</h3>
            <span className="pill">{cart.items.reduce((s, i) => s + i.qty, 0)} items</span>
          </div>

          {cartError && <div className="alert alert-err" style={{ margin: 0 }}>{cartError}</div>}

          {cart.items.length === 0 ? (
            <p style={{ color: "var(--muted)", fontSize: "0.88rem", margin: 0 }}>
              Your cart is empty. Ask Genie for suggestions to add safe dishes.
            </p>
          ) : (
            <div className="cart-list">
              {cart.items.map(item => (
                <div className="cart-item" key={item.dish_id}>
                  <div className="cart-item-top">
                    <span>{item.name}</span>
                    <span>₹{item.qty * item.price}</span>
                  </div>
                  <div className="cart-item-controls">
                    <div className="stepper">
                      <button
                        type="button"
                        aria-label={`Decrease ${item.name}`}
                        onClick={() => void updateCartItem(item.dish_id, item.qty - 1)}
                      >
                        −
                      </button>
                      <span style={{ minWidth: 18, textAlign: "center", fontSize: "0.85rem", fontWeight: 600 }}>
                        {item.qty}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase ${item.name}`}
                        onClick={() => void updateCartItem(item.dish_id, item.qty + 1)}
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: "4px 8px", fontSize: "0.76rem" }}
                      onClick={() => void updateCartItem(item.dish_id, 0)}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="cart-total">
            <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
              <span>Total</span>
              <span>₹{cart.total}</span>
            </div>
            {budget != null && (
              <>
                <div className="budget-bar">
                  <div
                    className={`budget-fill ${overBudget ? "over" : ""}`}
                    style={{ width: `${budgetPct}%` }}
                  />
                </div>
                <div style={{ fontSize: "0.76rem", color: overBudget ? "var(--warn)" : "var(--muted)" }}>
                  {overBudget
                    ? `₹${cart.total - budget} over your ₹${budget} budget`
                    : `₹${budget - cart.total} left in your ₹${budget} budget`}
                </div>
              </>
            )}
            <button
              type="button"
              className="btn btn-primary btn-full"
              disabled={cart.items.length === 0 || confirmBusy}
              onClick={() => void callConfirmEndpoint({ action: "preview_order" })}
            >
              Preview Order
            </button>
          </div>

          {placedOrder && (
            <div className="order-card">
              <div style={{ fontWeight: 700, color: "var(--ok)" }}>Latest Order</div>
              <div className="mono" style={{ fontSize: "0.75rem" }}>
                {placedOrder.order_id}
              </div>
              <div>
                Status: <strong>{placedOrder.status}</strong> · ₹{placedOrder.total}
                {placedOrder.eta_min ? ` · ~${placedOrder.eta_min} min` : ""}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

export function GenieApp({ mcpUrl }: { mcpUrl: string | null }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  const handleExpired = useCallback(() => {
    setProfile(null);
    setNotice("Your session has ended. Please log in again, or sign up if your account is gone.");
  }, []);

  const loadSession = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      if (!res.ok) {
        setProfile(null);
        return;
      }
      const data = await res.json();
      setProfile(data.profile as Profile);
    } catch {
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  if (loading) {
    return (
      <main className="auth-page">
        <div style={{ color: "var(--muted)", fontWeight: 600 }}>Loading Genie…</div>
      </main>
    );
  }

  if (!profile) {
    return <AuthView notice={notice} mcpUrl={mcpUrl} onAuthenticated={() => { setNotice(null); void loadSession(); }} />;
  }

  return <ChatWorkspace profile={profile} onLogout={() => setProfile(null)} onExpired={handleExpired} />;
}

import type React from "react";
import { useRef, useState } from "react";
import { LockKeyhole, MessageSquare, ShieldCheck, Sparkles, UserRound } from "lucide-react";
import { Icon } from "../../components/Icon.js";
import { Button } from "../../components/ui/Button.js";
import { useAuth } from "./AuthProvider.js";
import "./login.css";

export function LoginPage(): React.JSX.Element {
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const pageRef = useRef<HTMLElement>(null);

  function moveVisual(event: React.PointerEvent<HTMLElement>): void {
    if (
      event.pointerType !== "mouse" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / bounds.width - 0.5) * 2));
    const y = Math.max(-1, Math.min(1, ((event.clientY - bounds.top) / bounds.height - 0.5) * 2));
    pageRef.current?.style.setProperty("--login-x", x.toFixed(3));
    pageRef.current?.style.setProperty("--login-y", y.toFixed(3));
  }

  function resetVisual(): void {
    pageRef.current?.style.setProperty("--login-x", "0");
    pageRef.current?.style.setProperty("--login-y", "0");
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      await login({ email, password });
    } catch {
      setError("Invalid email or password.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main
      className="login-page login-interactive"
      ref={pageRef}
      onPointerMove={moveVisual}
      onPointerLeave={resetVisual}
      onPointerCancel={resetVisual}
      data-private={passwordFocused && !showPassword}
    >
      <div className="login-workspace">
        <div className="login-visual" aria-hidden="true">
          <div className="login-visual-track">
            <i />
            <i />
          </div>
          <div className="login-visual-tile login-visual-human">
            <span className="login-visual-symbol">
              <UserRound size={23} />
            </span>
            <span>Your team</span>
            <span className="login-visual-detail">
              <MessageSquare size={12} /> Personal touch
            </span>
          </div>
          <div className="login-visual-core">
            <Sparkles className="login-core-spark" size={38} />
            <ShieldCheck className="login-core-shield" size={38} />
            <span>Shilabs</span>
          </div>
          <div className="login-visual-tile login-visual-ai">
            <span className="login-visual-symbol">
              <Sparkles size={23} />
            </span>
            <span>AI follow-up</span>
            <span className="login-visual-detail">
              <LockKeyhole size={12} /> Human guided
            </span>
          </div>
          <div className="login-visual-caption">
            <span /> Better, together <span />
          </div>
        </div>
        <section className="login-panel" aria-labelledby="login-title">
          <div className="login-brand">
            <div className="login-brand-icon" aria-hidden="true">
              <Icon name="sparkles" size={18} />
            </div>
            <p className="eyebrow">Shilabs</p>
          </div>
          <h1 id="login-title">AI Sales Engine</h1>
          <p className="login-subtitle">Sign in to access your sales workspace</p>
          <form className="login-form" onSubmit={(event) => void handleSubmit(event)}>
            <div className="login-field">
              <label htmlFor="login-email">Email</label>
              <input
                autoComplete="email"
                id="login-email"
                name="email"
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@company.com"
                required
                type="email"
                value={email}
              />
            </div>
            <div className="login-field">
              <label htmlFor="login-password">Password</label>
              <div className="password-field">
                <input
                  autoComplete="current-password"
                  id="login-password"
                  name="password"
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your password"
                  required
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onFocus={() => setPasswordFocused(true)}
                  onBlur={() => setPasswordFocused(false)}
                />
                <button
                  aria-label={showPassword ? "Hide secret" : "Show secret"}
                  className="password-toggle"
                  onClick={() => setShowPassword((prev) => !prev)}
                  type="button"
                >
                  <Icon name={showPassword ? "eye-off" : "eye"} size={18} />
                </button>
              </div>
            </div>
            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
            <Button
              variant="primary"
              hoverLabel="Enter your workspace"
              disabled={submitting}
              aria-busy={submitting}
              type="submit"
            >
              {submitting ? "Signing in..." : "Sign in"}
            </Button>
          </form>
        </section>
      </div>
    </main>
  );
}

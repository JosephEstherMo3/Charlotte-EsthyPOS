"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  CheckCircle2,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { ATTRIBUTION } from "@/components/brand";
import { Alert, cn } from "@/components/ui";
import { ApiError, apiFetch, useApi } from "@/lib/client";
import { clearEmbeddedSession, getEmbeddedToken, setEmbeddedSession } from "@/lib/embedded-session";

export type AuthMode = "login" | "register" | "forgot-password" | "reset-password" | "verify-email" | "activate";

const primaryBtnCls =
  "mt-2 flex h-[50px] w-full cursor-pointer items-center justify-center gap-2.5 rounded-[9px] bg-[linear-gradient(105deg,#174fe1,#137be8)] px-6 text-sm font-semibold text-white shadow-[0_9px_20px_rgba(22,88,232,0.16)] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_13px_24px_rgba(22,88,232,0.23)] hover:saturate-110 active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0";

function AuthField({
  id,
  label,
  error,
  hint,
  required,
  labelRight,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  required?: boolean;
  labelRight?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="block text-xs font-semibold text-[#27334b]">
          {label}
          {required && <sup className="ml-0.5 text-[13px] text-[#e25461]">*</sup>}
        </label>
        {labelRight}
      </div>
      {children}
      {error ? (
        <p id={`${id}-err`} role="alert" className="pl-0.5 text-xs font-medium text-red-600">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="pl-0.5 text-xs text-[#64748b]">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

const inputCls = (invalid = false) =>
  cn(
    "h-[49px] w-full rounded-[9px] border bg-white px-3.5 text-[13px] text-[#0f172a] transition-all placeholder:text-[#a3adbd]",
    "focus:outline-none focus:ring-4",
    invalid
      ? "border-red-400 focus:border-red-500 focus:ring-red-500/10"
      : "border-[#dfe6f0] hover:border-[#c9d4e4] focus:border-[#4380fa] focus:ring-[#4380fa]/10",
  );

function PasswordField({
  id = "pwd",
  label = "Password",
  value,
  onChange,
  error,
  autoComplete,
  hint,
  placeholder = "Enter your password",
}: {
  id?: string;
  label?: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  autoComplete: string;
  hint?: string;
  placeholder?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <AuthField
      id={id}
      label={label}
      error={error}
      hint={hint}
      required
      labelRight={
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? "Hide password" : "Show password"}
          className="cursor-pointer px-1.5 py-0.5 text-[11px] font-medium text-[#687897] transition-colors hover:text-[#174fe1]"
        >
          {show ? "Hide" : "Show"}
        </button>
      }
    >
      <input
        id={id}
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        required
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-err` : hint ? `${id}-hint` : undefined}
        className={inputCls(!!error)}
      />
    </AuthField>
  );
}

function useSubmit() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});

  async function run(fn: () => Promise<void>, e?: FormEvent) {
    e?.preventDefault();
    if (loading) return;
    setLoading(true);
    setError("");
    setFields({});
    try {
      await fn();
    } catch (err) {
      const ae = err as ApiError;
      setError(ae.message || "Something went wrong. Please try again.");
      setFields(ae.fieldErrors ?? {});
    } finally {
      setLoading(false);
    }
  }

  /** Store the fallback credential, then open the dashboard. */
  function enter(session?: { token: string; expiresAt: string }) {
    if (session && session.expiresAt) {
      setEmbeddedSession(session);
    }
    window.location.href = "/dashboard";
  }

  return { loading, error, fields, run, enter, setError, setFields };
}

function LoginForm() {
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const s = useSubmit();

  useEffect(() => {
    let alive = true;
    if (!getEmbeddedToken()) return;
    apiFetch<{ authenticated: boolean }>("/api/auth/session")
      .then(({ authenticated }) => {
        if (alive && authenticated) s.enter();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    s.run(async () => {
      clearEmbeddedSession();
      const result = await apiFetch<{ session: { token: string; expiresAt: string } }>("/api/auth/login", {
        method: "POST",
        body: { email: email.trim().toLowerCase(), password },
      });
      s.enter(result.session);
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {params.get("expired") && (
        <Alert tone="warning">
          Your session ended before its normal expiry, so we signed you out for security. Please sign in again.
        </Alert>
      )}
      {params.get("reset") && <Alert tone="success">Password updated. You can now sign in.</Alert>}
      {params.get("activated") && (
        <Alert tone="success">
          Your staff account has been activated successfully! You can now sign in with your email and password.
        </Alert>
      )}
      {params.get("verified") && (
        <Alert tone="success">Your account has been created successfully. Sign in to continue.</Alert>
      )}
      {s.error && (
        <Alert tone="error">
          <p>{s.error}</p>
          {s.error.toLowerCase().includes("verify your email") && (
            <button
              type="button"
              onClick={async () => {
                if (!email) return;
                try {
                  await apiFetch("/api/auth/resend-verification", {
                    method: "POST",
                    body: { email: email.trim().toLowerCase() },
                  });
                  alert("Verification email resent! Check your inbox.");
                } catch (err: unknown) {
                  const message = err instanceof Error ? err.message : "Failed to resend verification email.";
                  alert(message);
                }
              }}
              className="mt-2 block text-xs font-bold text-blue-700 underline hover:text-blue-800"
            >
              Resend verification email to {email || "my address"} &rarr;
            </button>
          )}
        </Alert>
      )}

      <AuthField id="login-email" label="Email address" error={s.fields.email} required>
        <input
          id="login-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Enter your email address"
          autoComplete="email"
          required
          autoFocus
          className={inputCls(!!s.fields.email)}
        />
      </AuthField>

      <PasswordField
        id="login-pwd"
        label="Password"
        value={password}
        onChange={setPassword}
        error={s.fields.password}
        autoComplete="current-password"
        placeholder="Enter your password"
      />

      <div className="flex justify-end pt-0.5">
        <Link
          href="/forgot-password"
          className="text-xs font-semibold text-[#245bd2] hover:underline"
        >
          Forgot password? <span className="ml-0.5">&nearr;</span>
        </Link>
      </div>

      <button type="submit" disabled={s.loading} className={primaryBtnCls}>
        {s.loading && <Loader2 className="h-4 w-4 animate-spin" />}
        <span>{s.loading ? "Signing in…" : "Sign in"}</span>
        {!s.loading && <span className="text-lg leading-none">&rarr;</span>}
      </button>

      <div className="mt-3.5 rounded-[10px] border border-[#e7edf5] bg-[#f9fbfe] px-3.5 py-3.5 text-center">
        <p className="mb-2 text-[11px] text-[#69758a]">
          Want to start your own store or boutique?
        </p>
        <Link
          href="/register"
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#245bd2] hover:underline"
        >
          Create a Store Account <span>&rarr;</span>
        </Link>
      </div>
    </form>
  );
}

function CreatedPanel({
  email,
  verificationRequired,
  emailConfigured,
}: {
  email: string;
  verificationRequired: boolean;
  emailConfigured: boolean;
}) {
  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3.5 rounded-xl border border-emerald-200 bg-emerald-50/80 p-5 shadow-sm">
        <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" aria-hidden />
        <div>
          <p className="font-bold text-emerald-900">Your account has been created successfully.</p>
          <p className="mt-1.5 text-sm leading-relaxed text-emerald-800">
            {verificationRequired
              ? `We sent a verification link to ${email}. Open it to verify your email address, then sign in with the password you just chose.`
              : `You can now sign in with ${email} and the password you just chose.`}
          </p>
        </div>
      </div>
      {!verificationRequired && !emailConfigured && (
        <Alert tone="info">
          Email delivery is not configured on this server, so no verification message could be sent. Your address is
          recorded as verified.
        </Alert>
      )}
      <Link href={verificationRequired ? "/login?verified=1" : "/login"} className={primaryBtnCls}>
        <span>Go to sign in</span>
        <span className="text-lg leading-none">&rarr;</span>
      </Link>
    </div>
  );
}

function AuthorizedOnlyPanel() {
  return (
    <div className="space-y-6 text-center">
      <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-xl border border-amber-200 bg-amber-500/10 text-amber-600 shadow-sm">
        <ShieldCheck className="h-7 w-7" />
      </div>

      <div className="space-y-2">
        <h2 className="text-xl font-bold text-[#0f172a]">Self-Registration Closed</h2>
        <p className="text-sm leading-relaxed text-[#64748b]">
          Charlotte Esthy POS is a private store system. Accounts are only issued to authorized staff by store
          administrators in <strong>Team &amp; Permissions</strong>.
        </p>
      </div>

      <div className="space-y-2.5 rounded-[10px] border border-[#e7edf5] bg-[#f9fbfe] p-4 text-left">
        <p className="text-xs font-semibold text-[#27334b]">Need an account?</p>
        <ul className="list-disc space-y-1.5 pl-4 text-xs text-[#69758a]">
          <li>Ask your store owner or manager to add your account from their dashboard.</li>
          <li>Already received your login credentials? Sign in below.</li>
        </ul>
      </div>

      <Link href="/login" className={primaryBtnCls}>
        <span>Return to Sign in</span>
        <span className="text-lg leading-none">&rarr;</span>
      </Link>
    </div>
  );
}

function RegisterForm() {
  const [fullName, setFullName] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState<{ email: string; verificationRequired: boolean } | null>(null);
  const config = useApi<{ resetEmailConfigured: boolean; allowPublicRegistration?: boolean }>("/api/auth/config");
  const s = useSubmit();

  if (config.data && !config.data.allowPublicRegistration) {
    return <AuthorizedOnlyPanel />;
  }

  if (done) {
    return (
      <CreatedPanel
        email={done.email}
        verificationRequired={done.verificationRequired}
        emailConfigured={Boolean(config.data?.resetEmailConfigured)}
      />
    );
  }

  const handleRegister = (e: FormEvent) => {
    e.preventDefault();
    s.run(async () => {
      const res = await apiFetch<{ ok: boolean; verificationRequired: boolean; email: string }>("/api/auth/register", {
        method: "POST",
        body: { fullName, businessName, email: email.trim().toLowerCase(), password },
      });
      setDone({ email: res.email, verificationRequired: res.verificationRequired });
    });
  };

  return (
    <form onSubmit={handleRegister} className="space-y-4" noValidate>
      {s.error && <Alert tone="error">{s.error}</Alert>}

      <AuthField id="reg-name" label="Full name" error={s.fields.fullName} required>
        <input
          id="reg-name"
          type="text"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="Enter your full name"
          autoComplete="name"
          required
          autoFocus
          className={inputCls(!!s.fields.fullName)}
        />
      </AuthField>

      <AuthField id="reg-biz" label="Store or Boutique name" error={s.fields.businessName} required>
        <input
          id="reg-biz"
          type="text"
          value={businessName}
          onChange={(e) => setBusinessName(e.target.value)}
          placeholder="Enter your store or boutique name"
          required
          className={inputCls(!!s.fields.businessName)}
        />
      </AuthField>

      <AuthField id="reg-email" label="Email address" error={s.fields.email} required>
        <input
          id="reg-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Enter your email address"
          autoComplete="email"
          required
          className={inputCls(!!s.fields.email)}
        />
      </AuthField>

      <PasswordField
        id="reg-pwd"
        label="Password"
        value={password}
        onChange={setPassword}
        error={s.fields.password}
        autoComplete="new-password"
        hint="At least 8 characters."
        placeholder="Enter your password"
      />

      <button type="submit" disabled={s.loading} className={primaryBtnCls}>
        {s.loading && <Loader2 className="h-4 w-4 animate-spin" />}
        <span>{s.loading ? "Creating account…" : "Create store account"}</span>
        {!s.loading && <span className="text-lg leading-none">&rarr;</span>}
      </button>

      <p className="pt-1 text-center text-xs text-[#69758a]">
        Already have an account?{" "}
        <Link href="/login" className="font-semibold text-[#245bd2] hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}

function VerifyEmailForm() {
  const token = useSearchParams().get("token") ?? "";
  const valid = /^[A-Za-z0-9_-]{43}$/.test(token);
  const [state, setState] = useState<"working" | "done" | "error">(valid ? "working" : "error");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!valid) return;
    let alive = true;
    apiFetch("/api/auth/verify", { method: "POST", body: { token } })
      .then(() => {
        if (alive) setState("done");
      })
      .catch((err: ApiError) => {
        if (!alive) return;
        setError(err.message || "We could not verify this link. Please try again.");
        setState("error");
      });
    return () => {
      alive = false;
    };
  }, [token, valid]);

  if (!valid) {
    return (
      <div className="space-y-4">
        <Alert tone="error">This verification link is incomplete. Open the link from your email again.</Alert>
        <Link href="/login" className="block text-center text-xs font-semibold text-[#245bd2] hover:underline">
          Go to sign in
        </Link>
      </div>
    );
  }
  if (state === "working") {
    return (
      <div className="flex items-center justify-center gap-2.5 py-6 text-sm text-[#64748b]">
        <Loader2 className="h-5 w-5 animate-spin text-[#174fe1]" />
        <span>Verifying your email address…</span>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div className="space-y-4">
        <Alert tone="error">{error}</Alert>
        <Link href="/login" className="block text-center text-xs font-semibold text-[#245bd2] hover:underline">
          Go to sign in
        </Link>
      </div>
    );
  }
  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3.5 rounded-xl border border-emerald-200 bg-emerald-50/80 p-5 shadow-sm">
        <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" aria-hidden />
        <div>
          <p className="font-bold text-emerald-900">Your account has been created successfully.</p>
          <p className="mt-1.5 text-sm leading-relaxed text-emerald-800">
            Your email address is verified. Sign in to start using Charlotte Esthy.
          </p>
        </div>
      </div>
      <Link href="/login?verified=1" className={primaryBtnCls}>
        <span>Go to sign in</span>
        <span className="text-lg leading-none">&rarr;</span>
      </Link>
    </div>
  );
}

function ForgotForm() {
  const [email, setEmail] = useState("");
  const [requested, setRequested] = useState(false);
  const config = useApi<{ resetEmailConfigured: boolean }>("/api/auth/config");
  const s = useSubmit();

  if (config.error && !config.data) return <Alert tone="error">{config.error}</Alert>;
  if (!config.data) return <p className="py-4 text-center text-sm text-[#64748b]">Checking recovery options…</p>;

  if (!config.data.resetEmailConfigured) {
    return (
      <div className="space-y-4">
        <Alert tone="warning">
          <strong>Email password recovery isn&apos;t configured on this server.</strong> No email can be sent and no
          reset link has been created.
        </Alert>
        <div className="space-y-2 text-sm text-slate-700">
          <p>
            <strong>Know your password?</strong>{" "}
            <Link href="/login" className="font-semibold text-[#245bd2] underline">
              Sign in here
            </Link>
            .
          </p>
        </div>
      </div>
    );
  }

  if (requested) {
    return (
      <div className="space-y-4">
        <Alert tone="info">
          If <strong>{email}</strong> belongs to an account, you&apos;ll receive a reset link shortly.
        </Alert>
        <Link href="/login" className="block text-center text-xs font-semibold text-[#245bd2] hover:underline">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) =>
        s.run(async () => {
          await apiFetch("/api/auth/forgot", { method: "POST", body: { email } });
          setRequested(true);
        }, e)
      }
    >
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <AuthField id="forgot-email" label="Email address" error={s.fields.email} required>
        <input
          id="forgot-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Enter your email address"
          autoComplete="email"
          required
          autoFocus
          className={inputCls(!!s.fields.email)}
        />
      </AuthField>
      <button type="submit" disabled={s.loading} className={primaryBtnCls}>
        {s.loading && <Loader2 className="h-4 w-4 animate-spin" />}
        <span>{s.loading ? "Requesting…" : "Request reset email"}</span>
        {!s.loading && <span className="text-lg leading-none">&rarr;</span>}
      </button>
      <Link href="/login" className="block pt-1 text-center text-xs font-semibold text-[#245bd2] hover:underline">
        Back to sign in
      </Link>
    </form>
  );
}

function ActivateForm() {
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const s = useSubmit();

  if (!token) {
    return (
      <div className="space-y-4">
        <Alert tone="error">
          This activation link is missing its secure token. Please ask your store owner or manager to resend your
          invitation link.
        </Alert>
        <Link href="/login" className="block text-center text-xs font-semibold text-[#245bd2] hover:underline">
          Go to sign in
        </Link>
      </div>
    );
  }

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) =>
        s.run(async () => {
          if (password !== confirm) {
            throw new ApiError("Passwords do not match", 0, { confirm: "Passwords do not match" });
          }
          await apiFetch("/api/auth/activate", { method: "POST", body: { token, password } });
          window.location.href = "/login?activated=1";
        }, e)
      }
    >
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <div className="mb-2 rounded-[10px] border border-[#e7edf5] bg-[#f9fbfe] p-3.5 text-xs leading-relaxed text-[#53617a]">
        Welcome to Charlotte Esthy POS! Please choose your password below to activate your staff account.
      </div>
      <PasswordField
        id="activate-pwd"
        label="Create password"
        value={password}
        onChange={setPassword}
        error={s.fields.password}
        autoComplete="new-password"
        hint="Must be at least 8 characters."
        placeholder="Enter your new password"
      />
      <PasswordField
        id="activate-confirm"
        label="Confirm password"
        value={confirm}
        onChange={setConfirm}
        error={s.fields.confirm}
        autoComplete="new-password"
        placeholder="Confirm your new password"
      />
      <button type="submit" disabled={s.loading || password.length < 8} className={primaryBtnCls}>
        {s.loading && <Loader2 className="h-4 w-4 animate-spin" />}
        <span>{s.loading ? "Activating account…" : "Activate Account & Continue"}</span>
        {!s.loading && <span className="text-lg leading-none">&rarr;</span>}
      </button>
    </form>
  );
}

function ResetForm() {
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const s = useSubmit();
  if (!token) {
    return (
      <Alert tone="error">This reset link is missing its token. Please request a new link from the sign-in page.</Alert>
    );
  }
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) =>
        s.run(async () => {
          if (password !== confirm) throw new ApiError("Passwords do not match", 0, { confirm: "Passwords do not match" });
          await apiFetch("/api/auth/reset", { method: "POST", body: { token, password } });
          window.location.href = "/login?reset=1";
        }, e)
      }
    >
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <PasswordField
        id="new-pwd"
        label="New password"
        value={password}
        onChange={setPassword}
        error={s.fields.password}
        autoComplete="new-password"
        hint="At least 8 characters."
        placeholder="Enter your new password"
      />
      <PasswordField
        id="confirm-pwd"
        label="Confirm new password"
        value={confirm}
        onChange={setConfirm}
        error={s.fields.confirm}
        autoComplete="new-password"
        placeholder="Confirm your new password"
      />
      <button type="submit" disabled={s.loading} className={primaryBtnCls}>
        {s.loading && <Loader2 className="h-4 w-4 animate-spin" />}
        <span>{s.loading ? "Updating…" : "Update password"}</span>
        {!s.loading && <span className="text-lg leading-none">&rarr;</span>}
      </button>
    </form>
  );
}

const COPY: Record<AuthMode, { eyebrow: string; title: string; subtitle: string }> = {
  login: {
    eyebrow: "Good to have you back",
    title: "Welcome back",
    subtitle: "Sign in to continue to your point of sale.",
  },
  register: {
    eyebrow: "Start your store",
    title: "Authorized Access",
    subtitle: "Charlotte Esthy POS staff portal",
  },
  "forgot-password": {
    eyebrow: "Account recovery",
    title: "Password recovery",
    subtitle: "Enter your email to receive recovery instructions.",
  },
  "reset-password": {
    eyebrow: "Security update",
    title: "Choose a new password",
    subtitle: "Pick a strong password you haven't used before.",
  },
  "verify-email": {
    eyebrow: "Email confirmation",
    title: "Verify your email",
    subtitle: "One quick step to finish creating your account.",
  },
  activate: {
    eyebrow: "Staff onboarding",
    title: "Activate staff account",
    subtitle: "Set your personal password to activate your staff account.",
  },
};

const BENEFITS = [
  { num: "01", text: "Receipts you can print, download and share" },
  { num: "02", text: "Live inventory with full stock history" },
  { num: "03", text: "Sales analytics from your real data" },
  { num: "04", text: "Role-based access for every team member" },
];

export function AuthScreen({ mode }: { mode: AuthMode }) {
  const { eyebrow, title, subtitle } = COPY[mode];

  let form: ReactNode;
  if (mode === "login") form = <LoginForm />;
  else if (mode === "register") form = <RegisterForm />;
  else if (mode === "forgot-password") form = <ForgotForm />;
  else if (mode === "verify-email") form = <VerifyEmailForm />;
  else if (mode === "activate") form = <ActivateForm />;
  else form = <ResetForm />;

  return (
    <main
      aria-label="Esthy-POS sign in"
      className="grid min-h-dvh w-full grid-cols-1 lg:grid-cols-[minmax(390px,0.92fr)_1.08fr]"
    >
      {/* ──────────────── LEFT BRAND PANEL ──────────────── */}
      <section className="relative flex flex-col justify-between overflow-hidden bg-[radial-gradient(ellipse_at_14%_45%,#16366d_0%,#111d41_45%,#0b1430_100%)] px-6 py-6 text-[#f8fbff] sm:px-8 sm:py-8 lg:min-h-dvh lg:px-[clamp(30px,5vw,76px)] lg:pt-[38px] lg:pb-[34px]">
        {/* Concentric subtle ring accent */}
        <div
          aria-hidden
          className="pointer-events-none absolute -right-[290px] top-[17%] h-[520px] w-[520px] rounded-full border border-[#4c83d8]/20 shadow-[0_0_0_48px_rgba(76,131,216,0.06),0_0_0_100px_rgba(76,131,216,0.035)]"
        />

        {/* Brand Lockup */}
        <div className="relative z-10 flex items-center gap-3">
          <img
            src="/logo-badge.png"
            alt="Esthy-POS badge"
            className="h-[34px] w-10 object-contain"
          />
          <div>
            <strong className="block text-base font-bold tracking-[-0.03em] text-white">
              Esthy-POS
              <span className="ml-1 text-[10px] font-bold text-[#38d1df]">OS</span>
            </strong>
            <small className="mt-0.5 block text-[11px] text-[#aab7d2]">
              Intelligent Retail System
            </small>
          </div>
        </div>

        {/* Hero Copy & Numbered Benefits */}
        <div className="relative z-10 my-9 max-w-[580px] lg:my-10">
          <p className="mb-4 text-[10px] font-bold uppercase tracking-[0.18em] text-[#7797d2]">
            A clearer view of every sale
          </p>
          <h1 className="ce-arrive text-[2.45rem] font-semibold leading-[0.99] tracking-[-0.055em] text-white sm:text-[3.4rem] xl:text-[4.5rem]">
            Sell faster.
            <br />
            Know your numbers.
            <br />
            <em className="not-italic text-[#38d1df]">Stay in control.</em>
          </h1>
          <p className="my-5 max-w-[410px] text-sm leading-[1.7] text-[#bac7dc] sm:my-6 sm:text-[15px]">
            A calm, dependable point of sale built for shops that care about every receipt.
          </p>

          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1 lg:gap-[13px]">
            {BENEFITS.map((b, i) => (
              <li
                key={b.num}
                style={{ animationDelay: `${i * 80}ms` }}
                className="ce-rise flex items-center gap-3 text-xs text-[#e2eaf8] sm:text-[13px]"
              >
                <b className="grid h-[29px] w-[29px] flex-none place-items-center rounded-[9px] border border-[#45d8ea]/35 text-[9px] font-bold tracking-[0.05em] text-[#64ddeb]">
                  {b.num}
                </b>
                <span>{b.text}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Bottom Attribution & Corner POS Terminal */}
        <div className="relative z-10 flex items-center justify-between gap-4 pt-3 text-[11px] text-[#a9b8d4]">
          <span>{ATTRIBUTION}</span>
          <div
            aria-hidden
            className="pointer-events-none absolute -bottom-3 -right-4 grid h-[90px] w-[70px] place-items-center opacity-90 sm:h-[135px] sm:w-[100px]"
          >
            <img
              src="/pos-device-wide.png"
              alt=""
              className="h-full w-full object-contain drop-shadow-[0_12px_24px_rgba(2,9,28,0.6)]"
            />
          </div>
        </div>
      </section>

      {/* ──────────────── RIGHT FORM PANEL ──────────────── */}
      <section className="flex flex-1 flex-col items-center justify-between gap-6 bg-[radial-gradient(ellipse_at_50%_45%,#ffffff_0%,#f8faff_48%,#eef3f9_100%)] px-5 py-6 sm:px-8 sm:py-8 lg:min-h-dvh lg:px-[clamp(28px,5vw,76px)] lg:pt-[34px] lg:pb-[25px]">
        {/* Top System Status Strip */}
        <div className="flex w-full max-w-[520px] items-center justify-between text-[10px] tracking-[0.1em] text-[#8490a5]">
          <span className="font-bold text-[#53617a]">ESTHY / RETAIL SYSTEM</span>
          <span className="flex items-center gap-1.5 tracking-normal">
            <i className="h-1.5 w-1.5 rounded-full bg-[#24be9a] shadow-[0_0_0_4px_rgba(36,190,154,0.11)]" />
            Your store, in focus
          </span>
        </div>

        {/* Elevated Login Card */}
        <div
          style={{ animationDelay: "80ms" }}
          className="ce-rise w-full max-w-[448px] rounded-[20px] border border-[#e8edf5] bg-white px-6 py-7 shadow-[0_24px_70px_rgba(28,53,96,0.05),0_3px_10px_rgba(28,53,96,0.03)] sm:px-[42px] sm:pt-[38px] sm:pb-[30px]"
        >
          <div className="mb-6 flex h-[45px] w-16 items-center">
            <img
              src="/logo-badge.png"
              alt="Esthy-POS"
              className="h-[43px] w-[60px] object-contain"
            />
          </div>

          <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.18em] text-[#4569a6]">
            {eyebrow}
          </p>
          <h2 className="text-[31px] font-bold leading-[1.05] tracking-[-0.045em] text-[#0f172a] sm:text-[34px]">
            {title}
          </h2>
          <p className="mt-2.5 mb-7 text-[13px] text-[#64748b]">{subtitle}</p>

          {form}
        </div>

        {/* Bottom Footer Strip */}
        <div className="flex w-full max-w-[520px] items-center justify-between text-[10px] tracking-[0.03em] text-[#8490a5]">
          <span className="font-bold tracking-[0.1em] text-[#53617a]">ESTHY-POS OS</span>
          <span className="text-right italic text-[#929db0]">{ATTRIBUTION}</span>
        </div>
      </section>
    </main>
  );
}

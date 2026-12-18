"use client";

import { Eye, EyeSlash } from "@phosphor-icons/react";
import { useState } from "react";

export function LoginForm({
  initialError = false,
  rateLimited = false,
  signedOut = false,
}: {
  initialError?: boolean;
  rateLimited?: boolean;
  signedOut?: boolean;
}) {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(
    rateLimited
      ? "Too many failed attempts. Please wait a few minutes and try again."
      : initialError
        ? "Incorrect password. Please try again."
        : null,
  );
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password.trim()) {
      setError("Enter the dashboard password to continue.");
      return;
    }
    setSubmitting(true);
    setError(null);

    try {
      const response = await fetch("/dashboard/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ password }),
      });

      if (response.ok) {
        // /dashboard is a standalone HTML Route Handler (not an App Router RSC page), so trigger a full navigation.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign("/dashboard");
        return;
      }

      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(payload?.error ?? "Incorrect password. Please try again.");
      setSubmitting(false);
    } catch {
      setError("Could not reach the server. Please try again.");
      setSubmitting(false);
    }
  }

  return (
    <form
      method="post"
      action="/dashboard/auth/login"
      onSubmit={handleSubmit}
      className="mt-10"
      noValidate
    >
      {signedOut && !error && (
        <p role="status" className="mb-6 border-t border-rule pt-4 text-[15px] text-ink">
          You&apos;re signed out.
        </p>
      )}

      <label htmlFor="dashboard-password" className="block text-[15px] font-medium">
        Password
      </label>
      <div className="relative mt-2">
        <input
          id="dashboard-password"
          name="password"
          type={showPassword ? "text" : "password"}
          autoComplete="current-password"
          autoFocus
          required
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "dashboard-password-error" : undefined}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (error) setError(null);
          }}
          className={`h-12 w-full rounded-[14px] bg-wash pr-12 pl-4 text-[16px] text-ink ring-1 ring-inset outline-none! focus-visible:ring-2 ${
            error ? "ring-accent" : "ring-rule focus-visible:ring-ink"
          }`}
        />
        <button
          type="button"
          onClick={() => setShowPassword((v) => !v)}
          className="absolute top-0 right-0 inline-flex size-12 cursor-pointer items-center justify-center rounded-[14px] text-muted transition-colors hover:text-ink"
          aria-label={showPassword ? "Hide password" : "Show password"}
        >
          {showPassword ? (
            <EyeSlash className="size-[18px]" aria-hidden="true" />
          ) : (
            <Eye className="size-[18px]" aria-hidden="true" />
          )}
        </button>
      </div>

      {error && (
        <p id="dashboard-password-error" role="alert" className="mt-2.5 text-[14.5px] text-accent-hover">
          {error}
        </p>
      )}

      <button type="submit" disabled={submitting} className="btn-primary mt-4 h-12 w-full text-[15.5px] disabled:opacity-60">
        {submitting ? "Signing in..." : "Sign in"}
      </button>
    </form>
  );
}

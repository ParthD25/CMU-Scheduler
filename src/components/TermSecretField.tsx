"use client";
import { Copy, Eye, EyeOff } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button, Field } from "./ui";

/** Show / Hide / Copy for the anonymized-term secret. The value never leaves the browser. */
export function TermSecretField({
  value,
  onChange,
  disabled,
  hint,
  id,
  label = "Term secret",
  error,
}: {
  value: string;
  onChange: (secret: string) => void;
  disabled?: boolean;
  hint?: ReactNode;
  id?: string;
  label?: string;
  error?: ReactNode;
}) {
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!value) return;
    await navigator.clipboard.writeText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="stack-sm">
      <Field label={label} hint={hint} error={error}>
        <input
          id={id}
          type={show ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      </Field>
      <div className="cluster">
        <Button type="button" size="sm" icon={show ? EyeOff : Eye} disabled={disabled} onClick={() => setShow((v) => !v)}>
          {show ? "Hide" : "Show"}
        </Button>
        <Button type="button" size="sm" icon={Copy} disabled={disabled || !value} onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

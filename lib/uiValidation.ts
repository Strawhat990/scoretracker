export function validateProfilePin(pin: string): string | null {
  if (!pin) return null;
  if (!/^\d{4,6}$/.test(pin)) {
    return "Recovery PIN must be 4 to 6 digits.";
  }
  return null;
}

export function validateSyncCode(code: string): string | null {
  const cleaned = code.trim();
  if (!cleaned) return "Enter the 6-digit sync code.";
  if (!/^\d{6}$/.test(cleaned)) {
    return "Sync code must be exactly 6 digits.";
  }
  return null;
}

export function validateRecoveryFields(
  mode: "pin" | "key",
  fields: { regNo: string; pin: string; recoveryKey: string }
): { regNo?: string; pin?: string; recoveryKey?: string } {
  const errors: { regNo?: string; pin?: string; recoveryKey?: string } = {};
  if (mode === "pin") {
    if (!fields.regNo.trim()) {
      errors.regNo = "Enter your registration number.";
    }
    if (!fields.pin) {
      errors.pin = "Enter your 4 to 6 digit Recovery PIN.";
    } else if (!/^\d{4,6}$/.test(fields.pin)) {
      errors.pin = "Recovery PIN must be 4 to 6 digits.";
    }
  } else {
    if (fields.recoveryKey.trim().length < 10) {
      errors.recoveryKey = "Enter your full backup recovery key.";
    }
  }
  return errors;
}

export function validateMarkString(raw: string, max: number): string | null {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === ".") return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    return "Enter a valid positive score.";
  }
  if (num > max) {
    return `Maximum allowed is ${max}.`;
  }
  return null;
}

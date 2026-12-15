// Deterministic formatting helpers shared by server logs and client UI.

/** Format a number as Indonesian Rupiah, e.g. 15000000 -> "Rp 15.000.000". */
export function formatRupiah(value: number): string {
  const rounded = Math.round(Number.isFinite(value) ? value : 0);
  const negative = rounded < 0;
  const digits = Math.abs(rounded)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}Rp ${digits}`;
}

/** Format a percentage-point rate (2 -> "2%", 4 -> "4%", 0 -> "—"). */
export function formatTaxRate(rate: number | null | undefined): string {
  if (!rate || rate <= 0) return "—";
  return `${Number.isInteger(rate) ? rate : rate.toFixed(2)}%`;
}

/** Deterministic timestamp formatting in Western Indonesia Time (UTC+7). */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const formatted = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Jakarta",
  }).format(date);
  return `${formatted.replace(",", "")} WIB`;
}

/** Human label for the Prisma service category enum-like value. */
export function formatServiceCategory(category: string): string {
  return category
    .split("_")
    .map((part) => part.charAt(0) + part.slice(1).toLowerCase())
    .join(" ");
}

/** Mask a bank account number, keeping only the last 4 digits. */
export function maskBankAccount(account: string): string {
  const clean = account.replace(/\s+/g, "");
  if (clean.length <= 4) return "****";
  return `${"*".repeat(Math.min(8, clean.length - 4))}${clean.slice(-4)}`;
}

/** Safe JSON pretty-print for trace payload inspection. */
export function prettyJson(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

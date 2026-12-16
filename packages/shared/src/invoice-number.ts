export class InvoiceNumberError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoiceNumberError";
  }
}

/** Allocate the next business-scoped invoice number for a calendar year. */
export function nextInvoiceNumber(previous: string | null, year: number): string {
  if (!Number.isInteger(year) || year < 2000 || year > 9999) {
    throw new InvoiceNumberError("Invoice year is invalid");
  }
  const prefix = `INV-${year}-`;
  if (previous === null || !previous.startsWith(prefix)) {
    return `${prefix}000001`;
  }
  const sequence = previous.slice(prefix.length);
  if (!/^\d{6}$/.test(sequence)) {
    throw new InvoiceNumberError("The previous invoice number is invalid");
  }
  const next = (BigInt(sequence) + BigInt(1)).toString().padStart(6, "0");
  if (next.length > 6) {
    throw new InvoiceNumberError("The invoice number sequence is exhausted for this year");
  }
  return `${prefix}${next}`;
}

import { MoneyError, formatMinorUnits, parseMinorUnits } from "./money";

const QUANTITY_DECIMALS = 6;
const QUANTITY_SCALE = BigInt(1_000_000);

export type QuotedLine = {
  description: string;
  quantity: string;
  unitPrice: string;
  unitAmountMinor: bigint;
  lineTotalMinor: bigint;
  position: number;
};

export type InvoiceQuote = {
  currency: string;
  decimals: number;
  lines: QuotedLine[];
  subtotalMinor: bigint;
  taxMinor: bigint;
  discountMinor: bigint;
  totalMinor: bigint;
};

function multiplyByQuantity(unitMinor: bigint, quantityScaled: bigint): bigint {
  const product = unitMinor * quantityScaled;
  return (product + QUANTITY_SCALE / BigInt(2)) / QUANTITY_SCALE;
}

/**
 * Invoice totals in integer minor units. The caller passes the currency's decimal places from the
 * server-side currency registry, so this function holds no currency list of its own.
 */
export function quoteInvoice(input: {
  currency: string;
  decimals: number;
  items: Array<{ description: string; quantity: string; unitPrice: string }>;
  tax: string;
  discount: string;
}): InvoiceQuote {
  const decimals = input.decimals;
  if (input.items.length < 1) throw new MoneyError("Add at least one line item");
  const lines = input.items.map((item, position) => {
    const quantityScaled = parseMinorUnits(item.quantity, QUANTITY_DECIMALS);
    if (quantityScaled <= BigInt(0)) throw new MoneyError("Quantity must be greater than zero");
    const unitAmountMinor = parseMinorUnits(item.unitPrice, decimals);
    if (unitAmountMinor < BigInt(0)) throw new MoneyError("Unit price cannot be negative");
    return {
      description: item.description,
      quantity: formatMinorUnits(quantityScaled, QUANTITY_DECIMALS),
      unitPrice: formatMinorUnits(unitAmountMinor, decimals),
      unitAmountMinor,
      lineTotalMinor: multiplyByQuantity(unitAmountMinor, quantityScaled),
      position,
    };
  });
  const subtotalMinor = lines.reduce((sum, line) => sum + line.lineTotalMinor, BigInt(0));
  const taxMinor = parseMinorUnits(input.tax, decimals);
  const discountMinor = parseMinorUnits(input.discount, decimals);
  if (taxMinor < BigInt(0) || discountMinor < BigInt(0)) throw new MoneyError("Tax and discount cannot be negative");
  if (discountMinor > subtotalMinor + taxMinor) throw new MoneyError("Discount cannot exceed the subtotal plus tax");
  return {
    currency: input.currency,
    decimals,
    lines,
    subtotalMinor,
    taxMinor,
    discountMinor,
    totalMinor: subtotalMinor + taxMinor - discountMinor,
  };
}

export function formatQuote(quote: InvoiceQuote) {
  return {
    subtotal: formatMinorUnits(quote.subtotalMinor, quote.decimals),
    tax: formatMinorUnits(quote.taxMinor, quote.decimals),
    discount: formatMinorUnits(quote.discountMinor, quote.decimals),
    totalAmount: formatMinorUnits(quote.totalMinor, quote.decimals),
    lines: quote.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      lineTotal: formatMinorUnits(line.lineTotalMinor, quote.decimals),
      position: line.position,
    })),
  };
}

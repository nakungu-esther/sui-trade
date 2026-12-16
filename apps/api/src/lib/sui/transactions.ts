import { Transaction, coinWithBalance } from "@mysten/sui/transactions";
import { normalizeSuiAddress } from "@mysten/sui/utils";
import { normalizeCoinType, referenceBytes, type SuitradeContract } from "./contract";

/**
 * Builders for unsigned transactions. The API never signs: a payer signs pay_invoice in their own
 * wallet, a business wallet signs confirm_recipient, and the operator signs admin calls with the
 * AdminCap wallet (a multisig in production). Nothing here holds or asks for a private key.
 */

export function buildPayInvoiceTransaction(input: {
  contract: SuitradeContract;
  payer: string;
  businessRef: string;
  invoiceRef: string;
  paymentRef: string;
  coinType: string;
  amount: bigint;
}): Transaction {
  if (input.amount <= 0n) throw new Error("Payment amount must be positive");
  const coinType = normalizeCoinType(input.coinType);
  const tx = new Transaction();
  tx.setSender(normalizeSuiAddress(input.payer));
  const payment = tx.add(coinWithBalance({ type: coinType, balance: input.amount }));
  tx.moveCall({
    target: `${input.contract.packageId}::payment::pay_invoice`,
    typeArguments: [coinType],
    arguments: [
      tx.object(input.contract.registryId),
      tx.pure.vector("u8", Array.from(referenceBytes(input.businessRef))),
      tx.pure.vector("u8", Array.from(referenceBytes(input.invoiceRef))),
      tx.pure.vector("u8", Array.from(referenceBytes(input.paymentRef))),
      payment,
      tx.pure.u64(input.amount),
      tx.object.clock(),
    ],
  });
  return tx;
}

/** Signed by the business wallet that the operator proposed. */
export function buildConfirmRecipientTransaction(input: {
  contract: SuitradeContract;
  wallet: string;
  businessRef: string;
}): Transaction {
  const tx = new Transaction();
  tx.setSender(normalizeSuiAddress(input.wallet));
  tx.moveCall({
    target: `${input.contract.packageId}::registry::confirm_recipient`,
    arguments: [tx.object(input.contract.registryId), tx.pure.vector("u8", Array.from(referenceBytes(input.businessRef)))],
  });
  return tx;
}

/** For the operator to review and sign with the AdminCap holder. */
export function buildRegisterBusinessTransaction(input: {
  contract: SuitradeContract;
  adminCapId: string;
  operator: string;
  businessRef: string;
  recipient: string;
}): Transaction {
  const tx = new Transaction();
  tx.setSender(normalizeSuiAddress(input.operator));
  tx.moveCall({
    target: `${input.contract.packageId}::registry::register_business`,
    arguments: [
      tx.object(input.adminCapId),
      tx.object(input.contract.registryId),
      tx.pure.vector("u8", Array.from(referenceBytes(input.businessRef))),
      tx.pure.address(normalizeSuiAddress(input.recipient)),
    ],
  });
  return tx;
}

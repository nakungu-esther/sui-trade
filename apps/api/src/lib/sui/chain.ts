import { SuiGrpcClient } from "@mysten/sui/grpc";
import { isValidTransactionDigest } from "@mysten/sui/utils";
import { env } from "../../config/env";
import type { SuiNetwork } from "./contract";
import type { ChainTransaction } from "./payment-verification";

const DEFAULT_URLS: Record<SuiNetwork, string> = {
  localnet: "http://127.0.0.1:9000",
  devnet: "https://fullnode.devnet.sui.io:443",
  testnet: "https://fullnode.testnet.sui.io:443",
  mainnet: "https://fullnode.mainnet.sui.io:443",
};

/** Reads transactions from a full node. Tests swap this for a fixture source. */
export interface TransactionSource {
  getTransaction(digest: string): Promise<ChainTransaction | null>;
}

export class GrpcTransactionSource implements TransactionSource {
  private readonly client: SuiGrpcClient;

  constructor(network: SuiNetwork = env.suiNetwork, baseUrl = env.suiRpcUrl ?? DEFAULT_URLS[network]) {
    this.client = new SuiGrpcClient({ network, baseUrl });
  }

  async getTransaction(digest: string): Promise<ChainTransaction | null> {
    if (!isValidTransactionDigest(digest)) return null;
    try {
      const result = await this.client.getTransaction({ digest, include: { events: true, balanceChanges: true } });
      const tx = result.Transaction ?? result.FailedTransaction;
      return {
        digest: tx.digest,
        status: { success: tx.status.success },
        checkpoint: tx.checkpoint,
        events: tx.events ?? [],
        sender: tx.sender,
        balanceChanges: tx.balanceChanges ?? [],
      };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }
}

function isNotFound(error: unknown): boolean {
  const code = (error as { code?: unknown }).code;
  return code === "NOT_FOUND" || code === 5;
}

let source: TransactionSource | null = null;

export function transactionSource(): TransactionSource {
  if (!source) source = new GrpcTransactionSource();
  return source;
}

export function setTransactionSource(next: TransactionSource | null): void {
  source = next;
}

/**
 * Human approval: the release of escrowed funds requires a signature from a
 * human approver key over the exact release payload. An agent cannot approve
 * its own payment, and an approval for one escrow cannot be replayed onto
 * another (the payload binds escrow id, seller DID, amount and proof hash).
 */
import { privateKeyToAccount } from "viem/accounts";
import { verifyMessage } from "viem";

export interface ReleaseApprovalPayload {
  escrowId: string;
  sellerDid: string;
  amount: string;
  proofHash: string;
  /** Unix seconds after which the approval is void. */
  expiresAt: number;
}

export function approvalMessage(p: ReleaseApprovalPayload): string {
  return [
    "TrustGate release approval",
    `escrow: ${p.escrowId}`,
    `seller: ${p.sellerDid}`,
    `amount: ${p.amount}`,
    `proof: ${p.proofHash}`,
    `expires: ${p.expiresAt}`,
  ].join("\n");
}

export async function signApproval(
  humanPrivateKey: string,
  payload: ReleaseApprovalPayload,
): Promise<{ approver: string; signature: string }> {
  const account = privateKeyToAccount(humanPrivateKey as `0x${string}`);
  const signature = await account.signMessage({
    message: approvalMessage(payload),
  });
  return { approver: account.address, signature };
}

export async function verifyApproval(
  payload: ReleaseApprovalPayload,
  approver: string,
  signature: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<{ ok: boolean; reason?: string }> {
  if (nowSeconds > payload.expiresAt) {
    return { ok: false, reason: "approval expired" };
  }
  const ok = await verifyMessage({
    address: approver as `0x${string}`,
    message: approvalMessage(payload),
    signature: signature as `0x${string}`,
  });
  return ok ? { ok: true } : { ok: false, reason: "signature mismatch" };
}

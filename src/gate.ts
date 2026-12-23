/**
 * TrustGate policy engine + escrow state machine + hash-chained audit log.
 *
 * The gate sits in front of an escrow release. Funds move only when every
 * policy check passes:
 *   1. the seller agent's did:t3n identity resolves on Terminal 3 (T3N),
 *   2. a human approver has signed this exact release,
 *   3. the amount is within the human-set limit,
 *   4. proof of work is anchored (hash) and the deadline has not passed.
 * Every decision — allow or block — is appended to a hash-chained audit log
 * so the trail can be verified after the fact and tampering is detectable.
 */
import { createHash, randomUUID } from "node:crypto";
import { verifyApproval, type ReleaseApprovalPayload } from "./approval.js";
import type { CounterpartyCheck } from "./t3n.js";

export type EscrowStatus = "locked" | "released" | "refunded";

export interface Escrow {
  id: string;
  buyerDid: string;
  sellerDid: string;
  amount: string;
  taskHash: string;
  proofHash: string | null;
  deadline: number; // unix seconds
  status: EscrowStatus;
  createdAt: number;
}

export interface Policy {
  /** Human approver address allowed to sign releases. */
  humanApprover: string;
  /** Maximum amount a single release may move. */
  maxReleaseAmount: number;
  /** Require a T3N-hosted agent card for the seller. */
  requireAgentCard: boolean;
}

export interface AuditEntry {
  seq: number;
  at: number;
  escrowId: string;
  action: string;
  decision: "allow" | "block" | "info";
  detail: string;
  prevHash: string;
  hash: string;
}

export class AuditLog {
  entries: AuditEntry[] = [];

  append(
    escrowId: string,
    action: string,
    decision: AuditEntry["decision"],
    detail: string,
  ): AuditEntry {
    const prevHash = this.entries.at(-1)?.hash ?? "GENESIS";
    const base = {
      seq: this.entries.length,
      at: Math.floor(Date.now() / 1000),
      escrowId,
      action,
      decision,
      detail,
      prevHash,
    };
    const hash = createHash("sha256")
      .update(JSON.stringify(base))
      .digest("hex");
    const entry = { ...base, hash };
    this.entries.push(entry);
    return entry;
  }

  /** Recompute the chain; returns the first broken sequence number or -1. */
  verify(): number {
    let prevHash = "GENESIS";
    for (const e of this.entries) {
      const { hash, ...base } = e;
      const recomputed = createHash("sha256")
        .update(JSON.stringify(base))
        .digest("hex");
      if (e.prevHash !== prevHash || recomputed !== hash) return e.seq;
      prevHash = hash;
    }
    return -1;
  }
}

export class TrustGate {
  escrows = new Map<string, Escrow>();
  audit = new AuditLog();

  constructor(private policy: Policy) {}

  createEscrow(input: {
    buyerDid: string;
    sellerDid: string;
    amount: string;
    taskHash: string;
    deadline: number;
  }): Escrow {
    const escrow: Escrow = {
      id: randomUUID(),
      proofHash: null,
      status: "locked",
      createdAt: Math.floor(Date.now() / 1000),
      ...input,
    };
    this.escrows.set(escrow.id, escrow);
    this.audit.append(
      escrow.id,
      "create",
      "info",
      `locked ${escrow.amount} for seller ${escrow.sellerDid} task ${escrow.taskHash}`,
    );
    return escrow;
  }

  deliverProof(escrowId: string, proofHash: string): Escrow {
    const escrow = this.mustGet(escrowId);
    if (escrow.status !== "locked") throw new Error("escrow not locked");
    escrow.proofHash = proofHash;
    this.audit.append(escrowId, "proof", "info", `proof anchored ${proofHash}`);
    return escrow;
  }

  /**
   * Attempt to release. `counterparty` is the live Terminal 3 verification
   * of the seller; `approval` is the human signature, or null when the
   * agent tries to release on its own authority.
   */
  async release(
    escrowId: string,
    counterparty: CounterpartyCheck,
    approval: { approver: string; signature: string } | null,
  ): Promise<{ released: boolean; reasons: string[] }> {
    const escrow = this.mustGet(escrowId);
    const reasons: string[] = [];
    const now = Math.floor(Date.now() / 1000);

    if (escrow.status !== "locked") reasons.push(`escrow is ${escrow.status}`);
    if (!escrow.proofHash) reasons.push("no proof of work anchored");
    if (now > escrow.deadline) reasons.push("deadline passed, refund path only");
    if (Number(escrow.amount) > this.policy.maxReleaseAmount)
      reasons.push(
        `amount ${escrow.amount} exceeds human-set limit ${this.policy.maxReleaseAmount}`,
      );

    if (counterparty.did !== escrow.sellerDid)
      reasons.push("counterparty check is for a different DID");
    if (!counterparty.didResolves)
      reasons.push("seller did:t3n does not resolve on Terminal 3");
    if (this.policy.requireAgentCard && !counterparty.cardHosted)
      reasons.push("seller has no T3N-hosted agent card");
    if (counterparty.card && counterparty.card.active === false)
      reasons.push("seller agent card is inactive");

    if (!approval) {
      reasons.push("no human approval — agents cannot release on their own");
    } else if (approval.approver.toLowerCase() !== this.policy.humanApprover.toLowerCase()) {
      reasons.push("approval signed by a key that is not the human approver");
    } else if (escrow.proofHash) {
      const payload: ReleaseApprovalPayload = {
        escrowId: escrow.id,
        sellerDid: escrow.sellerDid,
        amount: escrow.amount,
        proofHash: escrow.proofHash,
        expiresAt: escrow.deadline,
      };
      const check = await verifyApproval(
        payload,
        approval.approver,
        approval.signature,
        now,
      );
      if (!check.ok) reasons.push(`human approval invalid: ${check.reason}`);
    }

    if (reasons.length > 0) {
      this.audit.append(escrowId, "release", "block", reasons.join("; "));
      return { released: false, reasons };
    }

    escrow.status = "released";
    this.audit.append(
      escrowId,
      "release",
      "allow",
      `released ${escrow.amount} to ${escrow.sellerDid} ` +
        `(DID verified on T3N, human approval signed, proof ${escrow.proofHash})`,
    );
    return { released: true, reasons: [] };
  }

  refund(escrowId: string): { refunded: boolean; reasons: string[] } {
    const escrow = this.mustGet(escrowId);
    const now = Math.floor(Date.now() / 1000);
    if (escrow.status !== "locked")
      return { refunded: false, reasons: [`escrow is ${escrow.status}`] };
    if (now <= escrow.deadline)
      return { refunded: false, reasons: ["deadline not reached yet"] };
    escrow.status = "refunded";
    this.audit.append(
      escrowId,
      "refund",
      "allow",
      `refunded ${escrow.amount} to buyer ${escrow.buyerDid} after deadline`,
    );
    return { refunded: true, reasons: [] };
  }

  private mustGet(id: string): Escrow {
    const escrow = this.escrows.get(id);
    if (!escrow) throw new Error(`unknown escrow ${id}`);
    return escrow;
  }
}

export function sha256(text: string): string {
  return "0x" + createHash("sha256").update(text).digest("hex");
}

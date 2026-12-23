import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { TrustGate, sha256 } from "../src/gate.js";
import { signApproval } from "../src/approval.js";
import type { CounterpartyCheck } from "../src/t3n.js";

const key = () => "0x" + randomBytes(32).toString("hex");
const humanKey = key();
const human = privateKeyToAccount(humanKey as `0x${string}`);

function setup() {
  const gate = new TrustGate({
    humanApprover: human.address,
    maxReleaseAmount: 100,
    requireAgentCard: false,
  });
  const escrow = gate.createEscrow({
    buyerDid: "did:t3n:buyer",
    sellerDid: "did:t3n:seller",
    amount: "25",
    taskHash: sha256("task"),
    deadline: Math.floor(Date.now() / 1000) + 3600,
  });
  gate.deliverProof(escrow.id, sha256("proof"));
  const check: CounterpartyCheck = {
    did: "did:t3n:seller",
    didResolves: true,
    boundOwnerAddress: null,
    cardHosted: false,
    card: null,
    findings: [],
  };
  return { gate, escrow, check };
}

async function approve(escrowId: string, proofHash: string, deadline: number) {
  return signApproval(humanKey, {
    escrowId,
    sellerDid: "did:t3n:seller",
    amount: "25",
    proofHash,
    expiresAt: deadline,
  });
}

test("release blocked without human approval", async () => {
  const { gate, escrow, check } = setup();
  const r = await gate.release(escrow.id, check, null);
  assert.equal(r.released, false);
  assert.match(r.reasons.join(" "), /no human approval/);
});

test("release blocked when seller DID does not resolve", async () => {
  const { gate, escrow, check } = setup();
  check.didResolves = false;
  const r = await gate.release(
    escrow.id,
    check,
    await approve(escrow.id, escrow.proofHash!, escrow.deadline),
  );
  assert.equal(r.released, false);
  assert.match(r.reasons.join(" "), /does not resolve/);
});

test("release succeeds with verified DID and human signature", async () => {
  const { gate, escrow, check } = setup();
  const r = await gate.release(
    escrow.id,
    check,
    await approve(escrow.id, escrow.proofHash!, escrow.deadline),
  );
  assert.equal(r.released, true);
  assert.equal(escrow.status, "released");
});

test("approval cannot be replayed onto another escrow", async () => {
  const { gate, escrow, check } = setup();
  const other = gate.createEscrow({
    buyerDid: "did:t3n:buyer",
    sellerDid: "did:t3n:seller",
    amount: "25",
    taskHash: sha256("other task"),
    deadline: escrow.deadline,
  });
  gate.deliverProof(other.id, escrow.proofHash!);
  const r = await gate.release(
    other.id,
    check,
    await approve(escrow.id, escrow.proofHash!, escrow.deadline),
  );
  assert.equal(r.released, false);
});

test("amount above human limit is blocked", async () => {
  const { gate, check } = setup();
  const big = gate.createEscrow({
    buyerDid: "did:t3n:buyer",
    sellerDid: "did:t3n:seller",
    amount: "500",
    taskHash: sha256("big task"),
    deadline: Math.floor(Date.now() / 1000) + 3600,
  });
  gate.deliverProof(big.id, sha256("proof"));
  const approval = await signApproval(humanKey, {
    escrowId: big.id,
    sellerDid: "did:t3n:seller",
    amount: "500",
    proofHash: big.proofHash!,
    expiresAt: big.deadline,
  });
  const r = await gate.release(big.id, check, approval);
  assert.equal(r.released, false);
  assert.match(r.reasons.join(" "), /exceeds human-set limit/);
});

test("audit chain detects tampering", async () => {
  const { gate, escrow, check } = setup();
  await gate.release(escrow.id, check, null);
  assert.equal(gate.audit.verify(), -1);
  gate.audit.entries[0].detail = "forged";
  assert.equal(gate.audit.verify(), 0);
});

test("refund only after deadline", () => {
  const { gate, escrow } = setup();
  assert.equal(gate.refund(escrow.id).refunded, false);
  escrow.deadline = Math.floor(Date.now() / 1000) - 1;
  assert.equal(gate.refund(escrow.id).refunded, true);
});

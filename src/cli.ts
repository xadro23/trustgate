/**
 * TrustGate demo: a buyer agent hires a seller agent. Both authenticate to
 * Terminal 3 (T3N) testnet and receive did:t3n identities. The escrow
 * release is blocked until the seller's identity verifies on T3N AND a human
 * signs the release. Every decision lands in a hash-chained audit log.
 *
 * Keys live in .env (gitignored). If T3N_API_KEY is set (a key claimed from
 * https://www.terminal3.io/claim-page, which carries test credits), it is
 * used for the seller agent so its agent card can be hosted on T3N;
 * otherwise fresh agent keys are generated — authentication and DID
 * resolution still run against the live testnet.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { authenticateAgent, verifyCounterparty } from "./t3n.js";
import { TrustGate, sha256 } from "./gate.js";
import { signApproval } from "./approval.js";

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  if (existsSync(".env")) {
    for (const line of readFileSync(".env", "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m) env[m[1]] = m[2].trim();
    }
  }
  let dirty = false;
  for (const name of ["BUYER_KEY", "SELLER_KEY", "HUMAN_KEY"]) {
    if (!env[name]) {
      env[name] = "0x" + randomBytes(32).toString("hex");
      dirty = true;
    }
  }
  if (dirty) {
    writeFileSync(
      ".env",
      Object.entries(env)
        .map(([k, v]) => `${k}=${v}`)
        .join("\n") + "\n",
      { mode: 0o600 },
    );
  }
  return env;
}

const env = loadEnv();
const sellerKey = process.env.T3N_API_KEY ?? env.SELLER_KEY;
const human = privateKeyToAccount(env.HUMAN_KEY as `0x${string}`);

console.log("== TrustGate demo (Terminal 3 testnet) ==\n");
console.log("1. Agents authenticate to T3N and receive did:t3n identities");
const buyer = await authenticateAgent(env.BUYER_KEY);
console.log(`   buyer agent : ${buyer.did}`);
const seller = await authenticateAgent(sellerKey);
console.log(`   seller agent: ${seller.did}`);
console.log(`   human approver: ${human.address}\n`);

const gate = new TrustGate({
  humanApprover: human.address,
  maxReleaseAmount: 100,
  requireAgentCard: false,
});

console.log("2. Buyer locks escrow for a task");
const escrow = gate.createEscrow({
  buyerDid: buyer.did,
  sellerDid: seller.did,
  amount: "25",
  taskHash: sha256("summarize the Q4 market report into 5 bullets"),
  deadline: Math.floor(Date.now() / 1000) + 3600,
});
console.log(`   escrow ${escrow.id} locked 25 (task ${escrow.taskHash.slice(0, 18)}...)\n`);

console.log("3. Seller delivers proof of work");
gate.deliverProof(escrow.id, sha256("delivered: 5-bullet summary, doc v1"));
console.log("   proof hash anchored\n");

console.log("4. Buyer agent tries to release on its own authority");
const check = await verifyCounterparty(seller.did);
for (const f of check.findings) console.log(`   [T3N] ${f}`);
const blocked = await gate.release(escrow.id, check, null);
console.log(`   released=${blocked.released} — ${blocked.reasons.join("; ")}\n`);

console.log("5. Human reviews and signs the release");
const approval = await signApproval(env.HUMAN_KEY, {
  escrowId: escrow.id,
  sellerDid: seller.did,
  amount: escrow.amount,
  proofHash: escrow.proofHash!,
  expiresAt: escrow.deadline,
});
console.log(`   approval signed by ${approval.approver}\n`);

console.log("6. Release through the gate");
const done = await gate.release(escrow.id, check, approval);
console.log(`   released=${done.released} status=${escrow.status}\n`);

console.log("7. Audit trail (hash-chained)");
for (const e of gate.audit.entries) {
  console.log(
    `   #${e.seq} ${e.action.padEnd(7)} ${e.decision.padEnd(5)} ${e.detail} [${e.hash.slice(0, 12)}...]`,
  );
}
const broken = gate.audit.verify();
console.log(
  broken === -1
    ? "   audit chain verified: intact"
    : `   audit chain BROKEN at entry ${broken}`,
);

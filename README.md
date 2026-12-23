# TrustGate — the trust gate for agent-to-agent payments

AI agents are starting to hire and pay each other. The missing piece is not
the payment rail, it is the trust check in front of it: *is the agent on the
other side who it claims to be, and did a human actually approve this
payment?*

TrustGate is that check, built on [Terminal 3](https://terminal3.io) (T3N).
An escrow release only goes through when **all** of these hold:

1. **Verified agent identity** — the seller agent authenticates to T3N with
   its own key and holds a `did:t3n` identity bound by the network. Before
   release, TrustGate resolves that DID through Terminal 3's public
   resolver and fetches its T3N-hosted agent card when one is published.
2. **Human approval** — a human approver signs the exact release payload
   (escrow id, seller DID, amount, proof hash, expiry). Agents cannot
   release funds on their own authority, and an approval cannot be replayed
   onto a different escrow.
3. **Policy limits** — per-release amount cap set by the human, proof of
   work anchored by hash, deadline enforced (refund path after expiry).
4. **Auditable execution** — every decision, allow or block, is appended to
   a hash-chained audit log. Tampering with any entry breaks the chain.

## How Terminal 3 is used

- `src/t3n.ts` uses the official `@terminal3/t3n-sdk`: `T3nClient` with a
  verified trust anchor (`resolveTrustAnchor`), encrypted-session handshake,
  and SIWE-style `authenticate()` — each agent gets its `did:t3n` from the
  network, never derived locally.
- Counterparty verification reads the public endpoints
  `GET /api/did/<did>` and `GET /api/agent-card/<did>` on the T3N testnet
  node — no key required, anyone can re-check the same evidence.
- `agent-card.json` is the seller's ERC-8004 agent card. Publishing it with
  `t3n agent host-card` is a metered write: it needs a key claimed from the
  [Terminal 3 claim page](https://www.terminal3.io/claim-page) (self-serve,
  test credits included). With `T3N_API_KEY` set to a claimed key,
  `npm run register` hosts the card and the gate's verification then finds
  it live. Without credits the gate still verifies the DID itself and
  reports the missing card honestly instead of pretending.

## Run the demo

Prerequisites: Node.js 20+.

```bash
npm install
npm run demo
```

The demo generates buyer/seller/human keys into `.env` (gitignored, mode
600), authenticates both agents to the **live T3N testnet**, locks an
escrow, anchors proof, shows the release being **blocked** without human
approval, then releases after the human signs — and prints the verified
audit chain.

```bash
npm test          # 7 unit tests: policy, replay, limits, audit tampering
npm run register  # host the seller agent card on T3N (needs claimed credits)
```

## Architecture

```
buyer agent ──did:t3n──┐
                       ├─ TrustGate ── verify DID + card on T3N (public reads)
seller agent ─did:t3n──┘      │
human approver ──signs────────┤
                              ├─ policy: limit, proof, deadline
                              ├─ escrow state machine (locked/released/refunded)
                              └─ hash-chained audit log
```

TrustGate is the policy layer; it composes with any escrow rail underneath
(the same gate can front an on-chain escrow release call). Roadmap:
organisation-owned agents with private cards, member delegation so the
human grants scoped authority instead of signing each release, TEE contract
holding the policy itself, and reputation from settled audit history.

Built for the Terminal 3 Build+Scale Agent Micro Grant (DoraHacks).
Testnet only; no real funds.

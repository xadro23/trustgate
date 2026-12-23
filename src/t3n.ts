/**
 * Terminal 3 (T3N) integration layer.
 *
 * Everything in this file talks to the real T3N testnet through the official
 * @terminal3/t3n-sdk: agents authenticate with their own secp256k1 key and
 * receive a did:t3n identity bound by the network, and counterparty DIDs /
 * agent cards are resolved through the public, unauthenticated endpoints.
 */
import {
  T3nClient,
  setEnvironment,
  loadWasmComponent,
  resolveTrustAnchor,
  eth_get_address,
  metamask_sign,
  createEthAuthInput,
  getNodeUrl,
} from "@terminal3/t3n-sdk";

export type T3nEnv = "testnet" | "production";

export interface AgentIdentity {
  /** did:t3n identity assigned and bound by the network at first auth. */
  did: string;
  /** Ethereum-style address derived from the agent key. */
  address: string;
}

let wasmComponent: Awaited<ReturnType<typeof loadWasmComponent>> | undefined;

/**
 * Authenticate an agent to T3N with its own key and read back its DID.
 * The DID is never derived locally; it is whatever the network returns.
 */
export async function authenticateAgent(
  privateKey: string,
  env: T3nEnv = "testnet",
): Promise<AgentIdentity> {
  setEnvironment(env);
  wasmComponent ??= await loadWasmComponent();
  const address = eth_get_address(privateKey);
  const client = new T3nClient({
    trustAnchor: await resolveTrustAnchor(env),
    wasmComponent,
    handlers: { EthSign: metamask_sign(address, undefined, privateKey) },
  });
  await client.handshake();
  const did = await client.authenticate(createEthAuthInput(address));
  return { did: did.value, address };
}

export interface DidDocument {
  id: string;
  verificationMethod?: Array<{
    id: string;
    type: string;
    controller: string;
    blockchainAccountId?: string;
  }>;
  service?: Array<{ id: string; type: string; serviceEndpoint: string }>;
  [key: string]: unknown;
}

export interface AgentCard {
  type?: string;
  name?: string;
  description?: string;
  active?: boolean;
  supportedTrust?: string[];
  services?: Array<{ name: string; endpoint: string; version?: string }>;
  [key: string]: unknown;
}

/** Resolve a did:t3n document through the public resolver. No key needed. */
export async function resolveDid(
  did: string,
  env: T3nEnv = "testnet",
): Promise<DidDocument | null> {
  setEnvironment(env);
  const res = await fetch(`${getNodeUrl()}/api/did/${did}`);
  if (!res.ok) return null;
  return (await res.json()) as DidDocument;
}

/**
 * Fetch the T3N-hosted agent card for a DID, if the agent has published one.
 * Returns null when no card is hosted (hosting is a metered write; an agent
 * whose key came from the Terminal 3 claim page carries test credits for it).
 */
export async function fetchAgentCard(
  did: string,
  env: T3nEnv = "testnet",
): Promise<AgentCard | null> {
  setEnvironment(env);
  const res = await fetch(`${getNodeUrl()}/api/agent-card/${did}`);
  if (!res.ok) return null;
  return (await res.json()) as AgentCard;
}

export interface CounterpartyCheck {
  did: string;
  /** The DID resolves on the network. */
  didResolves: boolean;
  /** Owner address bound in the DID document, when published. */
  boundOwnerAddress: string | null;
  /** A T3N-hosted agent card exists for this DID. */
  cardHosted: boolean;
  card: AgentCard | null;
  /** Human-readable findings, in check order. */
  findings: string[];
}

/**
 * Verify a counterparty agent before money moves: its DID must resolve on
 * T3N, and if it has published an agent card the card must be active.
 */
export async function verifyCounterparty(
  did: string,
  env: T3nEnv = "testnet",
): Promise<CounterpartyCheck> {
  const findings: string[] = [];
  const doc = await resolveDid(did, env);
  const didResolves = doc !== null && doc.id === did;
  findings.push(
    didResolves
      ? `DID resolves on T3N testnet: ${did}`
      : `DID does not resolve: ${did}`,
  );

  let boundOwnerAddress: string | null = null;
  const vm = doc?.verificationMethod?.[0];
  if (vm?.blockchainAccountId) {
    boundOwnerAddress = vm.blockchainAccountId.split(":").pop() ?? null;
    findings.push(`DID document binds owner key ${boundOwnerAddress}`);
  } else if (didResolves) {
    findings.push(
      "DID document is minimal (no published verification method yet — " +
        "it fills in when the agent registers its card)",
    );
  }

  const card = await fetchAgentCard(did, env);
  if (card) {
    findings.push(
      `Agent card hosted on T3N: "${card.name ?? "unnamed"}" ` +
        `active=${card.active !== false} trust=${(card.supportedTrust ?? []).join(",") || "n/a"}`,
    );
  } else {
    findings.push(
      "No T3N-hosted agent card yet (hosting is a metered write; " +
        "claim-page keys carry test credits for it)",
    );
  }

  return {
    did,
    didResolves,
    boundOwnerAddress,
    cardHosted: card !== null,
    card,
    findings,
  };
}

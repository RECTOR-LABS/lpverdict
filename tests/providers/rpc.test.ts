import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { getBase58Decoder } from "@solana/kit";

import { loadPolicy, type Policy } from "@/econ/policy";
import {
  PINNED_WHIRLPOOL_PROGRAM_ID,
} from "@/providers/program-id";
import {
  RpcClient,
  RpcRequestError,
  SnapshotUnstableError,
  StaleRpcError,
} from "@/providers/rpc";

const ALLOWED = "https://api.mainnet.example";

const createdFixtureDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await Promise.all(
    createdFixtureDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

interface RecordedRequest {
  method: string;
  params: unknown;
  id: unknown;
}

type RpcHandler = (method: string, params: unknown) => unknown;

/** Fake JSON-RPC transport: records every request body, answers with `handler`. */
function fakeTransport(handler: RpcHandler): { fetchMock: Mock; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      jsonrpc: string;
      id: unknown;
      method: string;
      params: unknown;
    };
    requests.push({ method: body.method, params: body.params, id: body.id });
    return jsonResponse({ jsonrpc: "2.0", id: body.id, result: handler(body.method, body.params) });
  });
  return { fetchMock, requests };
}

function accountValue(data: Uint8Array, owner: string) {
  return {
    data: [Buffer.from(data).toString("base64"), "base64"],
    owner,
    lamports: 1,
    executable: false,
  };
}

/** SPL/Token-2022 account bytes: mint[32] owner[32] amount u64 LE at offset 64. */
function tokenAccountBytes(amount: bigint): Uint8Array {
  const bytes = new Uint8Array(165);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(64, amount, true);
  return bytes;
}

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function networkClient(
  endpoint: string,
  allowlistOrigins: string[],
  fetchImpl: typeof fetch,
  policy?: Partial<Policy>,
): RpcClient {
  return new RpcClient(endpoint, allowlistOrigins, {
    fetchImpl,
    retryDelayMs: 0,
    ...(policy === undefined ? {} : { policy: { ...loadPolicy(), ...policy } }),
  });
}

async function makeFixtureDir(files: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "lpverdict-rpc-fixture-"));
  await mkdir(path.join(dir, "rpc"), { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    await writeFile(path.join(dir, "rpc", name), JSON.stringify(body));
  }
  createdFixtureDirs.push(dir);
  return dir;
}

describe("RpcClient allowlist", () => {
  beforeEach(() => {
    // vitest.config.ts sets LPVERDICT_FIXTURE_DIR globally; network-mode tests
    // neutralize it so the client constructs against the (stubbed) network.
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", "");
  });

  it("refuses a non-allowlisted endpoint before any RPC call", () => {
    const { fetchMock } = fakeTransport(() => null);
    expect(() => new RpcClient("https://evil.example", [ALLOWED], { fetchImpl: fetchMock as unknown as typeof fetch })).toThrow(
      "rpc endpoint not allowlisted",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts an allowlisted endpoint by origin (trailing slash normalized)", async () => {
    const { fetchMock, requests } = fakeTransport(() => 42);
    const client = networkClient(`${ALLOWED}/`, [ALLOWED], fetchMock as unknown as typeof fetch);
    await expect(client.getSlotFinalized()).resolves.toBe(42);
    expect(requests[0]?.method).toBe("getSlot");
  });

  it("treats an empty allowlist entry as unset, not as a wildcard or a nuke", async () => {
    const { fetchMock } = fakeTransport(() => 42);
    const mixed = ["", ALLOWED, "  "];
    expect(
      () => new RpcClient("https://evil.example", mixed, { fetchImpl: fetchMock as unknown as typeof fetch }),
    ).toThrow("rpc endpoint not allowlisted");
    const client = networkClient(ALLOWED, mixed, fetchMock as unknown as typeof fetch);
    await expect(client.getSlotFinalized()).resolves.toBe(42);
  });

  it("refuses every endpoint when the allowlist is empty", () => {
    const { fetchMock } = fakeTransport(() => null);
    expect(() => new RpcClient(ALLOWED, [], { fetchImpl: fetchMock as unknown as typeof fetch })).toThrow(
      "rpc endpoint not allowlisted",
    );
  });
});

describe("RpcClient.fromEnv network mode", () => {
  beforeEach(() => {
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", "");
  });

  it("builds a network client from SOLANA_RPC_URL and the comma-separated allowlist", async () => {
    const { fetchMock, requests } = fakeTransport(() => 42);
    vi.stubEnv("SOLANA_RPC_URL", "https://api.mainnet.example");
    vi.stubEnv("SOLANA_RPC_ALLOWLIST", "https://other.example,, https://api.mainnet.example");
    const client = RpcClient.fromEnv({ fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(client.getSlotFinalized()).resolves.toBe(42);
    expect(requests[0]?.method).toBe("getSlot");
  });

  it("refuses a non-allowlisted SOLANA_RPC_URL through the env path", () => {
    const { fetchMock } = fakeTransport(() => null);
    vi.stubEnv("SOLANA_RPC_URL", "https://evil.example");
    vi.stubEnv("SOLANA_RPC_ALLOWLIST", "https://api.mainnet.example");
    expect(() => RpcClient.fromEnv({ fetchImpl: fetchMock as unknown as typeof fetch })).toThrow(
      "rpc endpoint not allowlisted",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed when the RPC env is unset", () => {
    vi.stubEnv("SOLANA_RPC_URL", "");
    vi.stubEnv("SOLANA_RPC_ALLOWLIST", "");
    expect(() => RpcClient.fromEnv()).toThrow("SOLANA_RPC_URL not set");
  });
});

describe("RpcClient chunk consistency (getMultipleAccountsSameSlot)", () => {
  beforeEach(() => {
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", "");
  });

  function addresses(count: number): string[] {
    return Array.from({ length: count }, (_, i) => `Addr${i}`);
  }

  it("retries mismatched chunk slots and throws SnapshotUnstableError after policy attempts", async () => {
    const { fetchMock, requests } = fakeTransport((method, params) => {
      if (method !== "getMultipleAccounts") return null;
      const chunk = (params as [string[], unknown])[0];
      const slot = chunk.length === 100 ? 100 : 101; // scripted drift across chunks
      return {
        context: { slot },
        value: chunk.map((a) => accountValue(new Uint8Array([1]), a)),
      };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    await expect(client.getMultipleAccountsSameSlot(addresses(101))).rejects.toThrow(
      SnapshotUnstableError,
    );
    // 3 policy attempts x 2 chunks
    expect(requests.filter((r) => r.method === "getMultipleAccounts")).toHaveLength(6);
  });

  it("succeeds with merged accounts when every chunk reports the same slot", async () => {
    const { fetchMock, requests } = fakeTransport((method, params) => {
      if (method !== "getMultipleAccounts") return null;
      const [chunk, config] = params as [string[], Record<string, unknown>];
      expect(config).toEqual({ commitment: "finalized", encoding: "base64" });
      return {
        context: { slot: 100 },
        value: chunk.map((a, i) => accountValue(new Uint8Array([i % 256]), a)),
      };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    const result = await client.getMultipleAccountsSameSlot(addresses(101));
    expect(result.slot).toBe(100);
    expect(result.accounts).toHaveLength(101);
    // Merge preserves input order across chunks.
    expect(result.accounts[0]?.owner).toBe("Addr0");
    expect(result.accounts[99]?.owner).toBe("Addr99");
    expect(result.accounts[100]?.owner).toBe("Addr100");
    expect(result.accounts[100]?.data[0]).toBe(0); // per-chunk data index restarts
    expect(requests[0]?.params).toBeDefined();
  });

  it("caps retries by snapshotWindowSeconds, not only by attempt count", async () => {
    const { fetchMock, requests } = fakeTransport((method, params) => {
      if (method !== "getMultipleAccounts") return null;
      const chunk = (params as [string[], unknown])[0];
      const slot = chunk.length === 100 ? 100 : 101;
      return { context: { slot }, value: chunk.map((a) => accountValue(new Uint8Array([1]), a)) };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch, {
      snapshotWindowSeconds: 0,
    });

    await expect(client.getMultipleAccountsSameSlot(addresses(101))).rejects.toThrow(
      SnapshotUnstableError,
    );
    expect(requests.filter((r) => r.method === "getMultipleAccounts")).toHaveLength(2); // one attempt only
  });

  it("surfaces a JSON-RPC error object as RpcRequestError", async () => {
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { id: unknown };
      return jsonResponse({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32000, message: "node is behind" },
      });
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);
    await expect(client.getSlotFinalized()).rejects.toSatisfy(
      (e: unknown) => e instanceof RpcRequestError && e.code === -32000,
    );
  });
});

describe("RpcClient slot freshness", () => {
  beforeEach(() => {
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", "");
  });

  function client(): RpcClient {
    const { fetchMock } = fakeTransport(() => null);
    return networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);
  }

  it("throws StaleRpcError when lag exceeds slotLagMax", () => {
    expect(() => client().assertSlotFresh(103, 100)).toThrow(StaleRpcError);
    expect(() => client().assertSlotFresh(103, 100)).toThrow(/lag 3/);
  });

  it("accepts lag exactly at slotLagMax", () => {
    expect(() => client().assertSlotFresh(102, 100)).not.toThrow();
  });

  it("accepts a negative lag (context ahead of finalized)", () => {
    expect(() => client().assertSlotFresh(100, 102)).not.toThrow();
  });
});

describe("RpcClient blockhash and fee estimates", () => {
  beforeEach(() => {
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", "");
  });

  it("maps getFeeForMessage value to lamports bigint plus context slot", async () => {
    const { fetchMock, requests } = fakeTransport((method) => {
      if (method !== "getFeeForMessage") return null;
      return { context: { slot: 100 }, value: 5000 };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    const fee = await client.getFeeForMessage("msgBase64");
    expect(fee).toEqual({ lamports: BigInt(5000), slotContext: 100 });
    expect(requests[0]?.params).toEqual(["msgBase64", { commitment: "finalized" }]);
  });

  it("returns null from getFeeForMessage when the RPC value is null, never zero", async () => {
    const { fetchMock } = fakeTransport((method) => {
      if (method !== "getFeeForMessage") return null;
      return { context: { slot: 100 }, value: null };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    await expect(client.getFeeForMessage("msgBase64")).resolves.toBeNull();
  });

  it("returns null from getLatestBlockhash when the RPC value is null", async () => {
    const { fetchMock } = fakeTransport((method) => {
      if (method !== "getLatestBlockhash") return null;
      return { context: { slot: 100 }, value: null };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    await expect(client.getLatestBlockhash()).resolves.toBeNull();
  });

  it("returns the blockhash with a bigint lastValidBlockHeight", async () => {
    const { fetchMock, requests } = fakeTransport((method) => {
      if (method !== "getLatestBlockhash") return null;
      return {
        context: { slot: 100 },
        value: { blockhash: "BHash", lastValidBlockHeight: 999 },
      };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    const blockhash = await client.getLatestBlockhash();
    expect(blockhash).toEqual({ blockhash: "BHash", lastValidBlockHeight: BigInt(999) });
    expect(requests[0]?.params).toEqual([{ commitment: "finalized" }]);
  });
});

describe("RpcClient balances, token accounts and program accounts", () => {
  beforeEach(() => {
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", "");
  });

  it("returns the balance as bigint at finalized commitment", async () => {
    const { fetchMock, requests } = fakeTransport((method) => {
      if (method !== "getBalance") return null;
      return { context: { slot: 100 }, value: 123456789 };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    await expect(client.getBalance("OwnerAddr")).resolves.toBe(BigInt(123456789));
    expect(requests[0]?.params).toEqual(["OwnerAddr", { commitment: "finalized" }]);
  });

  it("decodes token account amounts from the SPL layout (amount at byte 64)", async () => {
    const { fetchMock, requests } = fakeTransport((method) => {
      if (method !== "getTokenAccountsByOwner") return null;
      return {
        context: { slot: 100 },
        value: [
          { pubkey: "Ata1", account: { data: [b64(tokenAccountBytes(BigInt(1_000_000))), "base64"], owner: "TokenProgram" } },
          { pubkey: "Ata2", account: { data: [b64(tokenAccountBytes(BigInt(42))), "base64"], owner: "TokenProgram" } },
        ],
      };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    const accounts = await client.getTokenAccountsByOwner("OwnerAddr", "MintAddr");
    expect(accounts).toEqual([{ amount: BigInt(1_000_000) }, { amount: BigInt(42) }]);
    expect(requests[0]?.params).toEqual([
      "OwnerAddr",
      { mint: "MintAddr" },
      { commitment: "finalized", encoding: "base64" },
    ]);
  });

  it("filters position mints by memcmp at offset 8 with a mint data slice", async () => {
    const mintABytes = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256);
    const mintBBytes = Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 5) % 256);
    const mintA = getBase58Decoder().decode(mintABytes);
    const mintB = getBase58Decoder().decode(mintBBytes);
    const { fetchMock, requests } = fakeTransport((method, params) => {
      if (method !== "getProgramAccounts") return null;
      const [programId, config] = params as [string, Record<string, unknown>];
      expect(programId).toBe(PINNED_WHIRLPOOL_PROGRAM_ID);
      expect(config.commitment).toBe("finalized");
      expect(config.encoding).toBe("base64");
      expect(config.filters).toEqual([{ memcmp: { offset: 8, bytes: "WhirlAddr" } }]);
      expect(config.dataSlice).toEqual({ offset: 40, length: 32 });
      return {
        context: { slot: 100 },
        value: [
          { pubkey: "Pos1", account: { data: [b64(mintABytes), "base64"], owner: "WhirlpoolProgram" } },
          { pubkey: "Pos2", account: { data: [b64(mintBBytes), "base64"], owner: "WhirlpoolProgram" } },
        ],
      };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    const mints = await client.getPositionMintsByWhirlpool("WhirlAddr");
    expect(mints).toEqual([mintA, mintB]);
    expect(requests).toHaveLength(1);
  });

  it("maps prioritization fees to microLamportsPerCu", async () => {
    const { fetchMock } = fakeTransport((method) => {
      if (method !== "getRecentPrioritizationFees") return null;
      return [
        { slot: 5, prioritizationFee: 1234 },
        { slot: 6, prioritizationFee: 0 },
      ];
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    await expect(client.getRecentPrioritizationFees()).resolves.toEqual([
      { microLamportsPerCu: 1234 },
      { microLamportsPerCu: 0 },
    ]);
  });

  it("simulates with sigVerify off, replaced blockhash and finalized commitment", async () => {
    const { fetchMock, requests } = fakeTransport((method) => {
      if (method !== "simulateTransaction") return null;
      return {
        value: { err: null, logs: ["Program log: x"], unitsConsumed: 4242 },
      };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    const sim = await client.simulateTransaction("txBase64");
    expect(sim).toEqual({ logs: ["Program log: x"], unitsConsumed: 4242, err: null });
    expect(requests[0]?.params).toEqual([
      "txBase64",
      { sigVerify: false, replaceRecentBlockhash: true, commitment: "finalized", encoding: "base64" },
    ]);
  });
});

describe("RpcClient fixture mode", () => {
  let fetchSpy: Mock;

  beforeEach(() => {
    // Zero network calls in fixture mode: any fetch attempt fails the test.
    fetchSpy = vi.fn(async () => {
      throw new Error("fixture mode must not touch the network");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("SOLANA_RPC_URL", "");
    vi.stubEnv("SOLANA_RPC_ALLOWLIST", "");
  });

  it("fromEnv serves a scripted account sequence with zero network calls", async () => {
    const fixtureDir = await makeFixtureDir({
      "manifest.json": {
        slots: [100, 105],
        accounts: {
          AcctA: [
            { slot: 100, data: b64(new Uint8Array([0, 1, 2])), owner: "Ownr1" },
            { slot: 105, data: b64(new Uint8Array([0, 1, 3])), owner: "Ownr1" },
          ],
          AcctB: [null, { slot: 105, data: b64(new Uint8Array([8])), owner: "Ownr2" }],
        },
      },
    });
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", fixtureDir);

    const client = RpcClient.fromEnv();
    const first = await client.getMultipleAccountsSameSlot(["AcctA", "AcctB"]);
    expect(first.slot).toBe(100);
    expect(first.accounts[0]).toEqual({ data: new Uint8Array([0, 1, 2]), owner: "Ownr1" });
    expect(first.accounts[1]).toBeNull();

    const second = await client.getMultipleAccountsSameSlot(["AcctA", "AcctB"]);
    expect(second.slot).toBe(105);
    expect(second.accounts[1]).toEqual({ data: new Uint8Array([8]), owner: "Ownr2" });

    // Exhausted scripts hold the last frame (steady state).
    const third = await client.getMultipleAccountsSameSlot(["AcctA", "AcctB"]);
    expect(third.slot).toBe(105);
    expect(third.accounts[0]).toEqual({ data: new Uint8Array([0, 1, 3]), owner: "Ownr1" });

    await expect(client.getSlotFinalized()).resolves.toBe(100);
    await expect(client.getSlotFinalized()).resolves.toBe(105);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("serves the remaining fixture methods offline", async () => {
    const fixtureDir = await makeFixtureDir({
      "manifest.json": {
        slots: [100],
        balances: { OwnerAddr: ["123"] },
        tokenAccounts: { OwnerAddr: { MintAddr: ["1000000"] } },
        positionMints: { WhirlAddr: ["MintA", "MintB"] },
        blockhashes: [{ blockhash: "BHash", lastValidBlockHeight: 999 }],
        feesForMessage: [{ lamports: 5000, slotContext: 100 }],
        prioritizationFees: [{ slot: 5, prioritizationFee: 1234 }],
        simulations: [{ logs: ["Program log: x"], unitsConsumed: 4242, err: null }],
      },
    });
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", fixtureDir);
    const client = RpcClient.fromEnv();

    await expect(client.getBalance("OwnerAddr")).resolves.toBe(BigInt(123));
    await expect(client.getTokenAccountsByOwner("OwnerAddr", "MintAddr")).resolves.toEqual([
      { amount: BigInt(1_000_000) },
    ]);
    await expect(client.getPositionMintsByWhirlpool("WhirlAddr")).resolves.toEqual([
      "MintA",
      "MintB",
    ]);
    await expect(client.getLatestBlockhash()).resolves.toEqual({
      blockhash: "BHash",
      lastValidBlockHeight: BigInt(999),
    });
    await expect(client.getFeeForMessage("msg")).resolves.toEqual({
      lamports: BigInt(5000),
      slotContext: 100,
    });
    await expect(client.getRecentPrioritizationFees()).resolves.toEqual([
      { microLamportsPerCu: 1234 },
    ]);
    await expect(client.simulateTransaction("tx")).resolves.toEqual({
      logs: ["Program log: x"],
      unitsConsumed: 4242,
      err: null,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("merges disjoint manifest keys across files and refuses ambiguous duplicates", async () => {
    const merged = await makeFixtureDir({
      "a-slots.json": { slots: [100], balances: { OwnerAddr: ["1"] } },
      "b-accounts.json": { accounts: { AcctA: [{ slot: 100, data: b64(new Uint8Array([1])), owner: "O" }] } },
    });
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", merged);
    const client = RpcClient.fromEnv();
    const read = await client.getMultipleAccountsSameSlot(["AcctA"]);
    expect(read.slot).toBe(100);
    await expect(client.getBalance("OwnerAddr")).resolves.toBe(BigInt(1));

    const dup = await makeFixtureDir({
      "one.json": { slots: [100] },
      "two.json": { slots: [200] },
    });
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", dup);
    await expect(RpcClient.fromEnv().getSlotFinalized()).rejects.toThrow(/section "slots" defined in both/);
  });

  it("fails closed when the fixture directory holds no manifests", async () => {
    const empty = await mkdtemp(path.join(tmpdir(), "lpverdict-rpc-fixture-empty-"));
    await mkdir(path.join(empty, "rpc"), { recursive: true });
    createdFixtureDirs.push(empty);
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", empty);
    await expect(RpcClient.fromEnv().getSlotFinalized()).rejects.toThrow(/no rpc fixture manifests/);
  });
});

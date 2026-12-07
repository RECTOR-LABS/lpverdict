import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { getBase58Decoder, getBase58Encoder } from "@solana/kit";
import { ORACLE_DISCRIMINATOR, POSITION_DISCRIMINATOR } from "@orca-so/whirlpools-client";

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
      expect(config.filters).toEqual([
        { memcmp: { offset: 0, bytes: getBase58Decoder().decode(POSITION_DISCRIMINATOR) } },
        { memcmp: { offset: 8, bytes: "WhirlAddr" } },
      ]);
      expect(config.dataSlice).toEqual({ offset: 40, length: 32 });
      // getProgramAccounts results ARE the account array — no `value` envelope.
      return [
        { pubkey: "Pos1", account: accountValue(mintABytes, "WhirlpoolProgram") },
        { pubkey: "Pos2", account: accountValue(mintBBytes, "WhirlpoolProgram") },
      ];
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    const mints = await client.getPositionMintsByWhirlpool("WhirlAddr");
    expect(mints).toEqual([mintA, mintB]);
    expect(requests).toHaveLength(1);
  });

  it("slices pool-scale position summaries off one memcmp-filtered read", async () => {
    const whirlpoolBytes = Uint8Array.from({ length: 32 }, (_, i) => (i * 5 + 1) % 256);
    const mintBytes = Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 7) % 256);
    const whirlpool = getBase58Decoder().decode(whirlpoolBytes);
    const mint = getBase58Decoder().decode(mintBytes);
    // Position slice from offset 8: whirlpool[32] mint[32] liquidity u128 tickLower i32 tickUpper i32.
    const slice = new Uint8Array(88);
    slice.set(whirlpoolBytes, 0);
    slice.set(mintBytes, 32);
    const view = new DataView(slice.buffer);
    const liquidity = (BigInt(0x0102) << BigInt(64)) | BigInt(9_999);
    view.setBigUint64(64, BigInt(9_999), true);
    view.setBigUint64(72, BigInt(0x0102), true);
    view.setInt32(80, -25400, true);
    view.setInt32(84, -24204, true);
    const { fetchMock, requests } = fakeTransport((method, params) => {
      if (method !== "getProgramAccounts") return null;
      const [programId, config] = params as [string, Record<string, unknown>];
      expect(programId).toBe(PINNED_WHIRLPOOL_PROGRAM_ID);
      expect(config.filters).toEqual([
        { memcmp: { offset: 0, bytes: getBase58Decoder().decode(POSITION_DISCRIMINATOR) } },
        { memcmp: { offset: 8, bytes: "WhirlAddr" } },
      ]);
      expect(config.dataSlice).toEqual({ offset: 8, length: 88 });
      return [{ pubkey: "Pos1", account: accountValue(slice, "WhirlpoolProgram") }];
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    const summaries = await client.getWhirlpoolPositionSummaries("WhirlAddr");
    expect(summaries).toEqual([
      {
        positionAccount: "Pos1",
        whirlpool,
        positionMint: mint,
        liquidity,
        tickLowerIndex: -25400,
        tickUpperIndex: -24204,
      },
    ]);
    expect(requests).toHaveLength(1);
  });

  it("excludes Oracle-shaped rows from both position reads (provider-model filters)", async () => {
    // Oracle accounts share the Position layout's whirlpool-first offset 8;
    // only the discriminator separates them. The fake models the provider:
    // apply every memcmp against the full account bytes, then serve the
    // requested slice — so the exclusion proves the REQUEST carries the
    // discriminator filter, and the consumer-side post-check has nothing
    // left to catch.
    const whirlpool = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
    const whirlpoolBytes = getBase58Encoder().encode(whirlpool);
    const mintBytes = Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 7) % 256);
    const positionRow = new Uint8Array(96);
    positionRow.set(POSITION_DISCRIMINATOR, 0);
    positionRow.set(whirlpoolBytes, 8);
    positionRow.set(mintBytes, 40);
    const oracleRow = new Uint8Array(96);
    oracleRow.set(ORACLE_DISCRIMINATOR, 0);
    oracleRow.set(whirlpoolBytes, 8);
    oracleRow.set(Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 3) % 256), 40);

    const fetchWithProviderModel = (slice: { offset: number; length: number }) => {
      const { fetchMock, requests } = fakeTransport((method, params) => {
        if (method !== "getProgramAccounts") return null;
        const [, config] = params as [string, { filters: { memcmp: { offset: number; bytes: string } }[]; dataSlice: { offset: number; length: number } }];
        expect(config.dataSlice).toEqual(slice);
        const matching = [positionRow, oracleRow].filter((full) =>
          config.filters.every(({ memcmp }) => {
            const expected = getBase58Encoder().encode(memcmp.bytes);
            return full
              .slice(memcmp.offset, memcmp.offset + expected.length)
              .every((byte, i) => byte === expected[i]);
          }),
        );
        return matching.map((full, i) => ({
          pubkey: `Row${i}`,
          account: accountValue(full.slice(slice.offset, slice.offset + slice.length), "WhirlpoolProgram"),
        }));
      });
      return { fetchMock, requests };
    };

    const mintsClient = networkClient(ALLOWED, [ALLOWED], fetchWithProviderModel({ offset: 40, length: 32 }).fetchMock as unknown as typeof fetch);
    await expect(mintsClient.getPositionMintsByWhirlpool(whirlpool)).resolves.toEqual([
      getBase58Decoder().decode(mintBytes),
    ]);

    const summariesClient = networkClient(ALLOWED, [ALLOWED], fetchWithProviderModel({ offset: 8, length: 88 }).fetchMock as unknown as typeof fetch);
    const summaries = await summariesClient.getWhirlpoolPositionSummaries(whirlpool);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.positionMint).toBe(getBase58Decoder().decode(mintBytes));
  });

  it("rejects position summaries in fixture mode (live-only facts)", async () => {
    const fixtureDir = await makeFixtureDir({
      "manifest.json": { slots: [100], positionMints: { WhirlAddr: ["MintA"] } },
    });
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", fixtureDir);
    const client = RpcClient.fromEnv();
    await expect(client.getWhirlpoolPositionSummaries("WhirlAddr")).rejects.toThrow(/live RPC/);
    await expect(client.getTokenAccountMintsByOwner("OwnerAddr", "TokenProgram")).rejects.toThrow(/live RPC/);
  });

  it("lists the mints an owner holds under one token program", async () => {
    const mintABytes = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256);
    const mintBBytes = Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 5) % 256);
    const mintA = getBase58Decoder().decode(mintABytes);
    const mintB = getBase58Decoder().decode(mintBBytes);
    // Token accounts carrying mint[0..32]: SPL layout with the mint written in.
    const mintedAccount = (mintBytes: Uint8Array) => {
      const bytes = tokenAccountBytes(BigInt(1));
      bytes.set(mintBytes, 0);
      return bytes;
    };
    const { fetchMock, requests } = fakeTransport((method, params) => {
      if (method !== "getTokenAccountsByOwner") return null;
      const [owner, filter] = params as [string, Record<string, string>];
      expect(owner).toBe("VaultAddr");
      expect(filter).toEqual({ programId: "TokenProgram" });
      return {
        context: { slot: 100 },
        value: [
          { pubkey: "Ata1", account: accountValue(mintedAccount(mintABytes), "OwnerProgram") },
          { pubkey: "Ata2", account: accountValue(mintedAccount(mintBBytes), "OwnerProgram") },
        ],
      };
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    const mints = await client.getTokenAccountMintsByOwner("VaultAddr", "TokenProgram");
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

  it("retries a transient 429 once and succeeds, honoring backoff", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("rate limited", { status: 429, headers: { "retry-after": "0" } });
      }
      return jsonResponse({ jsonrpc: "2.0", id: 1, result: 478_000_000 });
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    await expect(client.getSlotFinalized()).resolves.toBe(478_000_000);
    expect(calls).toBe(2);
  });

  it("surfaces permanent http failures without retrying", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return new Response("forbidden", { status: 401 });
    });
    const client = networkClient(ALLOWED, [ALLOWED], fetchMock as unknown as typeof fetch);

    await expect(client.getSlotFinalized()).rejects.toThrow(RpcRequestError);
    expect(calls).toBe(1);
  });

  it("exhausts bounded transport retries on a persistent 5xx", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return new Response("bad gateway", { status: 502 });
    });
    const client = new RpcClient(ALLOWED, [ALLOWED], {
      fetchImpl: fetchMock as unknown as typeof fetch,
      transportRetryBackoffMs: [1, 1],
    });

    await expect(client.getSlotFinalized()).rejects.toThrow(/http 502/);
    expect(calls).toBe(3);
  });

  it("exhausts bounded transport retries on a persistent 429, then a typed RpcRequestError", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return new Response("rate limited", { status: 429 });
    });
    const client = new RpcClient(ALLOWED, [ALLOWED], {
      fetchImpl: fetchMock as unknown as typeof fetch,
      transportRetryBackoffMs: [1, 1],
    });

    // Each retry re-sends the same single call (not the whole walk); after
    // the two bounded retries the failure is typed for the 503 mapping.
    const error = await client.getSlotFinalized().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcRequestError);
    expect((error as RpcRequestError).code).toBe(-1);
    expect((error as RpcRequestError).message).toBe("rpc getSlot failed (-1): http 429");
    expect(calls).toBe(3);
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

describe("RpcClient maxConcurrency gate", () => {
  beforeEach(() => {
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", "");
  });

  const client = (fetchMock: unknown, maxConcurrency?: number) =>
    new RpcClient(ALLOWED, [ALLOWED], {
      fetchImpl: fetchMock as typeof fetch,
      maxConcurrency,
    });

  /** Counting fetch stub: tracks peak in-flight sends while delaying 5ms. */
  function countingFetch(): { fetchMock: Mock; peak: () => number } {
    let inFlight = 0;
    let peakSeen = 0;
    const fetchMock = vi.fn(async () => {
      inFlight++;
      peakSeen = Math.max(peakSeen, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return jsonResponse({ jsonrpc: "2.0", id: 1, result: 1 });
    });
    return { fetchMock, peak: () => peakSeen };
  }

  it("does not gate when maxConcurrency is unset", async () => {
    const { fetchMock, peak } = countingFetch();
    const gated = client(fetchMock);
    await Promise.all(Array.from({ length: 20 }, () => gated.getSlotFinalized()));
    expect(fetchMock).toHaveBeenCalledTimes(20);
    expect(peak()).toBe(20);
  });

  it("caps in-flight sends at the limit while concurrent calls run", async () => {
    const { fetchMock, peak } = countingFetch();
    const gated = client(fetchMock, 3);
    await Promise.all(Array.from({ length: 20 }, () => gated.getSlotFinalized()));
    expect(fetchMock).toHaveBeenCalledTimes(20);
    expect(peak()).toBe(3);
  });

  it("releases the slot when a fetch fails, so the retry re-acquires", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls++;
      if (calls === 1) throw new Error("boom");
      return jsonResponse({ jsonrpc: "2.0", id: 1, result: 2 });
    });
    // Cap 1: if the failing send leaked its slot, the transport retry would
    // deadlock waiting to acquire instead of answering.
    const gated = new RpcClient(ALLOWED, [ALLOWED], {
      fetchImpl: fetchMock as typeof fetch,
      maxConcurrency: 1,
      transportRetryBackoffMs: [0, 0],
    });
    await expect(gated.getSlotFinalized()).resolves.toBe(2);
    expect(calls).toBe(2);
  });

  it("treats invalid values (0, -1, non-integer) as unset", async () => {
    const { fetchMock, peak } = countingFetch();
    for (const invalid of [0, -1, 1.5, Number.NaN]) {
      const gated = client(fetchMock, invalid);
      await Promise.all(Array.from({ length: 10 }, () => gated.getSlotFinalized()));
    }
    expect(fetchMock).toHaveBeenCalledTimes(40);
    expect(peak()).toBe(10);
  });
});

describe("RpcClient minSendIntervalMs pacing", () => {
  beforeEach(() => {
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", "");
  });

  const paced = (fetchMock: unknown, minSendIntervalMs?: number) =>
    new RpcClient(ALLOWED, [ALLOWED], {
      fetchImpl: fetchMock as typeof fetch,
      minSendIntervalMs,
    });

  /** Send-start tracking fetch stub: records Date.now() at each send. */
  function startTrackingFetch(): { fetchMock: Mock; starts: () => number[] } {
    const startsSeen: number[] = [];
    const fetchMock = vi.fn(async () => {
      startsSeen.push(Date.now());
      return jsonResponse({ jsonrpc: "2.0", id: 1, result: 1 });
    });
    return { fetchMock, starts: () => startsSeen };
  }

  it("spaces concurrent send starts at least one interval apart", async () => {
    const { fetchMock, starts } = startTrackingFetch();
    const pacedClient = paced(fetchMock, 40);
    await Promise.all(Array.from({ length: 4 }, () => pacedClient.getSlotFinalized()));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const times = starts().toSorted((a, b) => a - b);
    for (let i = 1; i < times.length; i++) {
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(35);
    }
  });

  it("does not pace when minSendIntervalMs is unset", async () => {
    const { fetchMock, starts } = startTrackingFetch();
    const unpaced = paced(fetchMock);
    await Promise.all(Array.from({ length: 6 }, () => unpaced.getSlotFinalized()));
    expect(fetchMock).toHaveBeenCalledTimes(6);
    const times = starts().toSorted((a, b) => a - b);
    expect(times[times.length - 1] - times[0]).toBeLessThan(200);
  });

  it("treats invalid values (0, -1, non-integer) as unset", async () => {
    const { fetchMock, starts } = startTrackingFetch();
    for (const invalid of [0, -1, 1.5, Number.NaN]) {
      const pacedClient = paced(fetchMock, invalid);
      await Promise.all(Array.from({ length: 2 }, () => pacedClient.getSlotFinalized()));
    }
    expect(fetchMock).toHaveBeenCalledTimes(8);
    const times = starts().toSorted((a, b) => a - b);
    expect(times[times.length - 1] - times[0]).toBeLessThan(200);
  });

  it("paces a retried attempt as a new send", async () => {
    let calls = 0;
    const startsSeen: number[] = [];
    const fetchMock = vi.fn(async () => {
      startsSeen.push(Date.now());
      calls++;
      if (calls === 1) throw new Error("boom");
      return jsonResponse({ jsonrpc: "2.0", id: 1, result: 2 });
    });
    const pacedClient = new RpcClient(ALLOWED, [ALLOWED], {
      fetchImpl: fetchMock as typeof fetch,
      minSendIntervalMs: 40,
      transportRetryBackoffMs: [0, 0],
    });
    await expect(pacedClient.getSlotFinalized()).resolves.toBe(2);
    expect(calls).toBe(2);
    expect(startsSeen[1] - startsSeen[0]).toBeGreaterThanOrEqual(35);
  });
});


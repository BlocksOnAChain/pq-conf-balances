/**
 * Proof attestation - SPEC §10 fallback "Verification: off-chain attestation (demo only)"
 * (docs/DECISIONS.md D-013). The attestor runs the full Plonky3 verifier and signs
 * keccak("pqcb/attest/v1" ‖ program ‖ kind ‖ keccak(proof) ‖ public inputs) with Ed25519; the
 * program checks the signature through the Ed25519 precompile.
 */
import { createKeyPairSignerFromPrivateKeyBytes, getAddressEncoder, signBytes, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { BUFFER_KIND, type ProofKind } from "./constants.js";
import type { PqcbCore } from "./core.js";
import { ed25519Ix } from "./instructions.js";
import { addrBytes, fromB64, fromHex, toB64 } from "./bytes.js";

export interface Attestor {
  /** Ed25519 public key stored as MintConfig.attestor. */
  address: Address;
  /** Returns the Ed25519 precompile instruction, or throws if the proof does not verify. */
  attest(kind: ProofKind, proof: Uint8Array, pubs: Uint8Array): Promise<Instruction>;
}

export interface AttestResponse {
  ok: boolean;
  publicKey?: string; // base64
  signature?: string; // base64
  message?: string; // base64
  error?: string;
}

/** Verify and sign in-process (CLI, services, tests). */
export async function createLocalAttestor(core: PqcbCore, programId: Address, secret32: Uint8Array): Promise<Attestor & { signer: KeyPairSigner; handle(kind: ProofKind, proof: Uint8Array, pubs: Uint8Array): Promise<AttestResponse> }> {
  const signer = await createKeyPairSignerFromPrivateKeyBytes(secret32);
  const pk = new Uint8Array(getAddressEncoder().encode(signer.address));
  const handle = async (kind: ProofKind, proof: Uint8Array, pubs: Uint8Array): Promise<AttestResponse> => {
    if (!core.verify(kind, proof, pubs)) return { ok: false, error: "ProofInvalid: Plonky3 verification failed" };
    const msg = core.attestationMessage(addrBytes(programId), BUFFER_KIND[kind], proof, pubs);
    const sig = new Uint8Array(await signBytes(signer.keyPair.privateKey, msg));
    return { ok: true, publicKey: toB64(pk), signature: toB64(sig), message: toB64(msg) };
  };
  return {
    address: signer.address,
    signer,
    handle,
    async attest(kind, proof, pubs) {
      const r = await handle(kind, proof, pubs);
      if (!r.ok) throw new Error(r.error);
      return ed25519Ix(pk, fromB64(r.signature!), fromB64(r.message!));
    },
  };
}

/** Attestor over HTTP (services/auditor exposes POST /attest). */
export function createRemoteAttestor(url: string, address: Address): Attestor {
  return {
    address,
    async attest(kind, proof, pubs) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, proof: toB64(proof), pubs: toB64(pubs) }),
      });
      const r = (await res.json()) as AttestResponse;
      if (!r.ok) throw new Error(r.error ?? "attestation refused");
      return ed25519Ix(fromB64(r.publicKey!), fromB64(r.signature!), fromB64(r.message!));
    },
  };
}

/**
 * A valid Ed25519 precompile instruction from a throwaway key (not the attestor). The program
 * finds no attestor signature and rejects with ProofInvalid. Used where a client submits a proof
 * the attestor refused to sign, so the rejection visibly comes from the program.
 */
export async function bogusAttestation(core: PqcbCore, programId: Address, kind: ProofKind, proof: Uint8Array, pubs: Uint8Array): Promise<Instruction> {
  const throwaway = await createKeyPairSignerFromPrivateKeyBytes(crypto.getRandomValues(new Uint8Array(32)));
  const msg = core.attestationMessage(addrBytes(programId), BUFFER_KIND[kind], proof, pubs);
  const sig = new Uint8Array(await signBytes(throwaway.keyPair.privateKey, msg));
  return ed25519Ix(new Uint8Array(getAddressEncoder().encode(throwaway.address)), sig, msg);
}

export const hexToBytes = fromHex;

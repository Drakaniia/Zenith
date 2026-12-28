import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// Node only treats `.mjs` (not `.sys.mjs`) as ESM without a custom loader.
async function loadYandexUtils() {
  const srcPath = new URL(
    "./src/browser/components/migration/YandexMigrationUtils.sys.mjs",
    import.meta.url
  );
  const dir = mkdtempSync(join(tmpdir(), "zenith-yandex-test-"));
  const copy = join(dir, "YandexMigrationUtils.mjs");
  writeFileSync(copy, readFileSync(srcPath, "utf8"), "utf8");
  const prevCrypto = globalThis.crypto;
  if (!globalThis.crypto?.subtle) {
    globalThis.crypto = webcrypto;
  }
  try {
    return await import(pathToFileURL(copy).href);
  } finally {
    if (!prevCrypto?.subtle) {
      globalThis.crypto = prevCrypto;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

const enc = new TextEncoder();

function bytesToBase64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

function pbFieldBytes(fieldNum, data) {
  const tag = (fieldNum << 3) | 2;
  const lenBytes = [];
  let len = data.length;
  while (len > 0x7f) {
    lenBytes.push((len & 0x7f) | 0x80);
    len >>>= 7;
  }
  lenBytes.push(len);
  return concatBytes(new Uint8Array([tag, ...lenBytes]), data);
}

async function aesGcmEncrypt(keyBytes, plaintext, aad = null) {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const key = await webcrypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
  const params = aad ? { name: "AES-GCM", iv, additionalData: aad } : { name: "AES-GCM", iv };
  const ct = new Uint8Array(await webcrypto.subtle.encrypt(params, key, plaintext));
  return concatBytes(iv, ct);
}

test("parseLocalEncryptorData extracts v10 blob and keyId from protobuf", async () => {
  const { parseLocalEncryptorData } = await loadYandexUtils();
  const fakeKeyId = new Uint8Array(32).fill(0xab);
  const fakeV10 = concatBytes(enc.encode("v10"), new Uint8Array(30).fill(0x11));
  const sub2 = concatBytes(pbFieldBytes(1, fakeKeyId), pbFieldBytes(2, fakeV10));
  const doc = concatBytes(new Uint8Array([0x08, 0x01]), pbFieldBytes(2, sub2));

  const parsed = parseLocalEncryptorData(doc);
  assert.deepEqual(parsed.keyId, fakeKeyId);
  assert.deepEqual(parsed.v10Blob, fakeV10);
  assert.equal(parsed.altBlob, null);
});

test("extractLocalEncryptorKey decrypts raw binary key bytes without UTF-8 loss", async () => {
  const { extractLocalEncryptorKey } = await loadYandexUtils();
  const osKeyBytes = webcrypto.getRandomValues(new Uint8Array(32));
  const osKey = await webcrypto.subtle.importKey(
    "raw",
    osKeyBytes,
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );
  const localKey = new Uint8Array(32);
  localKey.fill(0xff); // High bytes would corrupt if UTF-8 decoded.
  const keyId = new Uint8Array(32).fill(0x42);
  const inner = concatBytes(new Uint8Array([0x08, 0x01]), pbFieldBytes(2, localKey), keyId);
  const v10Blob = concatBytes(enc.encode("v10"), await aesGcmEncrypt(osKeyBytes, inner));
  const meta = concatBytes(
    new Uint8Array([0x08, 0x01]),
    pbFieldBytes(2, concatBytes(pbFieldBytes(1, keyId), pbFieldBytes(2, v10Blob)))
  );

  const got = await extractLocalEncryptorKey(meta, { _keyPromise: Promise.resolve(osKey) });
  assert.deepEqual(got, localKey);
});

test("unwrapSealedKey unwraps master-password PBKDF2 + AES-GCM + RSA-OAEP envelope and decrypts password with SHA-1 AAD", async () => {
  const { computeYandexAAD, decryptPasswordValue, unwrapSealedKey } =
    await loadYandexUtils();

  const masterPassword = "correct-horse-battery";
  const salt = webcrypto.getRandomValues(new Uint8Array(32));
  const iterations = 1000;
  const baseKey = await webcrypto.subtle.importKey(
    "raw",
    enc.encode(masterPassword),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const kek = new Uint8Array(
    await webcrypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      baseKey,
      256
    )
  );

  const rsa = await webcrypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["encrypt", "decrypt"]
  );
  const pkcs8 = new Uint8Array(await webcrypto.subtle.exportKey("pkcs8", rsa.privateKey));
  const dek = webcrypto.getRandomValues(new Uint8Array(32));
  // Real Yandex Browser v3 wraps both PKCS#8 and DEK in protobuf {1: 1, 2: bytes}
  // and passes decoded unlock_key_salt as AAD when encrypting encrypted_private_key.
  const pkcs8Pb = concatBytes(new Uint8Array([0x08, 0x01]), pbFieldBytes(2, pkcs8));
  const dekPb = concatBytes(new Uint8Array([0x08, 0x01]), pbFieldBytes(2, dek));
  const encPrivateKey = await aesGcmEncrypt(kek, pkcs8Pb, salt);
  const encDek = new Uint8Array(
    await webcrypto.subtle.encrypt({ name: "RSA-OAEP" }, rsa.publicKey, dekPb)
  );

  const sealed = {
    key_id: "a".repeat(64),
    unlock_key_salt: bytesToBase64(salt),
    unlock_key_iterations: iterations,
    encrypted_private_key: bytesToBase64(encPrivateKey),
    encrypted_encryption_key: bytesToBase64(encDek),
  };

  await assert.rejects(() => unwrapSealedKey(sealed, "wrong-password"));
  const unwrapped = await unwrapSealedKey(sealed, masterPassword);
  assert.deepEqual(unwrapped, dek);

  const row = {
    origin_url: "https://example.com/login",
    username_element: "user",
    username_value: "alice",
    password_element: "pass",
    signon_realm: "https://example.com/",
    encryption_key_id: "a".repeat(64),
  };
  const aad = await computeYandexAAD(row);
  assert.equal(aad.length, 20 + 64);
  const secretPw = "s3cr3t-p@ssw0rd!";
  const pwPayload = await aesGcmEncrypt(unwrapped, enc.encode(secretPw), aad);
  const storedBlob = enc.encode(bytesToBase64(pwPayload));

  const decrypted = await decryptPasswordValue(storedBlob, { row, key: unwrapped });
  assert.equal(decrypted, secretPw);
  assert.equal(await decryptPasswordValue(new Uint8Array(0), { row, key: unwrapped }), "");
});

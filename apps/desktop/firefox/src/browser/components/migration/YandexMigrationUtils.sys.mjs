/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Helpers for importing saved logins from Yandex Browser's `Ya Passman Data`
 * (and `Ya Passman Data For Account`) SQLite databases on Windows.
 *
 * Pure crypto/protobuf helpers are exported directly on `YandexMigrationUtils`
 * so they can be unit-tested without Gecko globals.
 */

const LOGIN_DB_NAMES = ["Ya Passman Data", "Ya Passman Data For Account"];
const VALID_SCHEMES = new Set(["https", "http", "ftp"]);
const AUTH_TYPE = {
  SCHEME_HTML: 0,
  SCHEME_BASIC: 1,
  SCHEME_DIGEST: 2,
};
const GCM_NONCE_LEN = 12;
const GCM_TAG_LEN = 16;
const V10_PREFIX = [0x76, 0x31, 0x30]; // "v10"
const MAX_MASTER_PASSWORD_ATTEMPTS = 5;

const gTextDecoder = new TextDecoder();
const gTextEncoder = new TextEncoder();

function toUint8Array(value) {
  if (!value) {
    return new Uint8Array(0);
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (typeof value === "string") {
    const out = new Uint8Array(value.length);
    for (let i = 0; i < value.length; i++) {
      out[i] = value.charCodeAt(i) & 0xff;
    }
    return out;
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return Uint8Array.from(value);
}

function base64ToBytes(b64) {
  const clean = b64.trim();
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesEqual(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function startsWithV10(bytes) {
  return (
    bytes.length >= V10_PREFIX.length + GCM_NONCE_LEN + GCM_TAG_LEN &&
    bytes[0] === V10_PREFIX[0] &&
    bytes[1] === V10_PREFIX[1] &&
    bytes[2] === V10_PREFIX[2]
  );
}

function tryDecodeBase64Ascii(bytes) {
  if (bytes.length < 4 || bytes.length % 4 !== 0) {
    return null;
  }
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    const ok =
      (c >= 0x41 && c <= 0x5a) || // A-Z
      (c >= 0x61 && c <= 0x7a) || // a-z
      (c >= 0x30 && c <= 0x39) || // 0-9
      c === 0x2b || // +
      c === 0x2f || // /
      c === 0x3d; // =
    if (!ok) {
      return null;
    }
  }
  try {
    return base64ToBytes(gTextDecoder.decode(bytes));
  } catch {
    return null;
  }
}

function readVarint(buf, offset) {
  let value = 0;
  let shift = 0;
  let i = offset;
  while (i < buf.length) {
    const b = buf[i++];
    value += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) {
      return { value, offset: i };
    }
    shift += 7;
    if (shift > 53) {
      throw new Error("Protobuf varint overflow");
    }
  }
  throw new Error("Truncated protobuf varint");
}

/**
 * Parses protobuf wire fields into `{ fieldNumber: value[] }` for varints and
 * length-delimited byte slices. Stops cleanly on unsupported wire types so
 * trailing non-protobuf metadata does not abort parsing.
 *
 * @param {Uint8Array} bytes
 * @returns {Map<number, Array<number|Uint8Array>>}
 */
export function parseProtobufFields(bytes) {
  const fields = new Map();
  let i = 0;
  while (i < bytes.length) {
    let tag;
    try {
      tag = readVarint(bytes, i);
    } catch {
      break;
    }
    i = tag.offset;
    const fieldNumber = tag.value >>> 3;
    const wireType = tag.value & 7;
    if (fieldNumber === 0) {
      break;
    }
    let val;
    if (wireType === 0) {
      let v;
      try {
        v = readVarint(bytes, i);
      } catch {
        break;
      }
      i = v.offset;
      val = v.value;
    } else if (wireType === 2) {
      let len;
      try {
        len = readVarint(bytes, i);
      } catch {
        break;
      }
      if (len.offset + len.value > bytes.length) {
        break;
      }
      val = bytes.subarray(len.offset, len.offset + len.value);
      i = len.offset + len.value;
    } else {
      break;
    }
    const list = fields.get(fieldNumber);
    if (list) {
      list.push(val);
    } else {
      fields.set(fieldNumber, [val]);
    }
  }
  return fields;
}

/**
 * Extracts wrapped local encryptor blobs from Yandex's `meta.local_encryptor_data`
 * protobuf record.
 *
 * @param {Uint8Array|number[]|ArrayBuffer} raw
 * @returns {{ v10Blob: Uint8Array|null, keyId: Uint8Array|null, altBlob: Uint8Array|null }}
 */
export function parseLocalEncryptorData(raw) {
  const bytes = toUint8Array(raw);
  const top = parseProtobufFields(bytes);
  const readSub = fieldNum => {
    const entry = top.get(fieldNum)?.[0];
    if (!(entry instanceof Uint8Array)) {
      return null;
    }
    const sub = parseProtobufFields(entry);
    const keyId = sub.get(1)?.[0];
    const blob = sub.get(2)?.[0];
    return {
      keyId: keyId instanceof Uint8Array ? keyId : null,
      blob: blob instanceof Uint8Array ? blob : null,
    };
  };
  const primary = readSub(2);
  const secondary = readSub(3);
  return {
    v10Blob: primary?.blob ?? null,
    keyId: primary?.keyId ?? secondary?.keyId ?? null,
    altBlob: secondary?.blob ?? null,
  };
}

/**
 * Computes Yandex Passman's Additional Authenticated Data from a login row:
 * `SHA-1(origin_url\0username_element\0username_value\0password_element\0signon_realm) || UTF-8(encryption_key_id)`.
 *
 * @param {object} row
 * @returns {Promise<Uint8Array>}
 */
export async function computeYandexAAD(row) {
  const joined = [
    row.origin_url || "",
    row.username_element || "",
    row.username_value || "",
    row.password_element || "",
    row.signon_realm || "",
  ].join("\0");
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-1", gTextEncoder.encode(joined))
  );
  if (!row.encryption_key_id) {
    return digest;
  }
  const keyIdBytes = gTextEncoder.encode(row.encryption_key_id);
  const out = new Uint8Array(digest.length + keyIdBytes.length);
  out.set(digest, 0);
  out.set(keyIdBytes, digest.length);
  return out;
}

async function importAesGcmKey(rawKeyBytes) {
  return crypto.subtle.importKey(
    "raw",
    rawKeyBytes,
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );
}

async function aesGcmDecrypt(key, payload, aad = null) {
  if (payload.length < GCM_NONCE_LEN + GCM_TAG_LEN) {
    throw new Error("AES-GCM payload too short");
  }
  const iv = payload.subarray(0, GCM_NONCE_LEN);
  const ciphertext = payload.subarray(GCM_NONCE_LEN);
  const params = aad ? { name: "AES-GCM", iv, additionalData: aad } : { name: "AES-GCM", iv };
  const cryptoKey = key instanceof Uint8Array ? await importAesGcmKey(key) : key;
  const plain = await crypto.subtle.decrypt(params, cryptoKey, ciphertext);
  return new Uint8Array(plain);
}

async function derivePbkdf2Key(secret, salt, iterations, hash = "SHA-256") {
  const secretBytes =
    secret instanceof Uint8Array ? secret : gTextEncoder.encode(secret);
  const baseKey = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}

/**
 * Extracts the 32-byte local AES-256 key from `meta.local_encryptor_data` using
 * a ChromeWindowsLoginCrypto instance (DPAPI + `Local State` `os_crypt.encrypted_key`).
 *
 * @param {Uint8Array|number[]|ArrayBuffer} rawMeta
 * @param {object} chromeCrypto
 * @returns {Promise<Uint8Array|null>}
 */
export async function extractLocalEncryptorKey(rawMeta, chromeCrypto) {
  const parsed = parseLocalEncryptorData(rawMeta);
  if (!parsed.v10Blob || !chromeCrypto) {
    return null;
  }
  let plain;
  if (startsWithV10(parsed.v10Blob)) {
    // Use _keyPromise directly so raw binary key bytes >= 0x80 are not UTF-8 corrupted.
    const osKey = await chromeCrypto._keyPromise;
    plain = await aesGcmDecrypt(osKey, parsed.v10Blob.subarray(V10_PREFIX.length));
  } else {
    return null;
  }
  const fields = parseProtobufFields(plain);
  const keyBytes = fields.get(2)?.[0];
  if (!(keyBytes instanceof Uint8Array) || keyBytes.length !== 32) {
    return null;
  }
  // Sanity check trailing 32-byte fingerprint when present.
  if (parsed.keyId && plain.length >= 36 + 32) {
    const tail = plain.subarray(36, 68);
    if (!bytesEqual(tail, parsed.keyId)) {
      console.warn("[zenith] Yandex local_encryptor_data key_id mismatch");
    }
  }
  return keyBytes;
}

/**
 * Attempts to unwrap a Yandex `active_keys.sealed_key` JSON envelope into the
 * 32-byte AES-256 data encryption key (DEK).
 *
 * shortcut: supports observed Yandex Browser v3 PBKDF2/AES-256-GCM/RSA-OAEP
 * envelopes; upgrade if Yandex introduces newer key-encryption algorithm IDs
 * or App-Bound Encryption.
 *
 * @param {string|object} sealedKeyInput
 * @param {string|Uint8Array} secret - Master password string or raw local key bytes.
 * @returns {Promise<Uint8Array>} 32-byte symmetric DEK
 */
export async function unwrapSealedKey(sealedKeyInput, secret) {
  const sealed =
    typeof sealedKeyInput === "string"
      ? JSON.parse(sealedKeyInput)
      : sealedKeyInput;

  const salt = base64ToBytes(sealed.unlock_key_salt);
  const iterations = Number(sealed.unlock_key_iterations) || 100000;
  const encPrivateKey = base64ToBytes(sealed.encrypted_private_key);
  const encDek = base64ToBytes(sealed.encrypted_encryption_key);

  const keyCandidates = [];
  if (secret instanceof Uint8Array) {
    keyCandidates.push(secret);
    keyCandidates.push(await derivePbkdf2Key(secret, salt, iterations, "SHA-256"));
  } else {
    keyCandidates.push(await derivePbkdf2Key(secret, salt, iterations, "SHA-256"));
    keyCandidates.push(await derivePbkdf2Key(secret, salt, iterations, "SHA-1"));
  }

  const keyIdBytes = sealed.key_id ? gTextEncoder.encode(sealed.key_id) : null;
  // Verified on Yandex Browser v3: encrypted_private_key uses decoded unlock_key_salt as AAD.
  let privateKeyPayload = null;
  let lastErr = null;
  for (const kek of keyCandidates) {
    for (const aad of [salt, null, keyIdBytes]) {
      try {
        privateKeyPayload = await aesGcmDecrypt(kek, encPrivateKey, aad);
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (privateKeyPayload) {
      break;
    }
  }
  if (!privateKeyPayload) {
    throw lastErr || new Error("Failed to decrypt Yandex private key");
  }

  // Yandex wraps the DER PKCS#8 private key inside protobuf field 2 ({1: 1, 2: pkcs8}).
  const pkcs8Candidate = parseProtobufFields(privateKeyPayload).get(2)?.[0];
  const pkcs8Bytes =
    pkcs8Candidate instanceof Uint8Array && pkcs8Candidate[0] === 0x30
      ? pkcs8Candidate
      : privateKeyPayload;

  for (const hash of ["SHA-256", "SHA-1"]) {
    try {
      const privateKey = await crypto.subtle.importKey(
        "pkcs8",
        pkcs8Bytes,
        { name: "RSA-OAEP", hash },
        false,
        ["decrypt"]
      );
      const dekPayload = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "RSA-OAEP" },
          privateKey,
          encDek
        )
      );
      // Yandex wraps the 32-byte DEK inside protobuf field 2 ({1: 1, 2: dek}).
      const dekCandidate = parseProtobufFields(dekPayload).get(2)?.[0];
      if (dekCandidate instanceof Uint8Array && dekCandidate.length === 32) {
        return dekCandidate;
      }
      return dekPayload;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Failed to unwrap Yandex encryption key");
}

/**
 * Decrypts a single Yandex `logins.password_value` field.
 *
 * @param {Uint8Array|number[]|ArrayBuffer|string} rawValue
 * @param {object} options
 * @param {object} [options.row] - Row fields used to compute Yandex SHA-1 AAD.
 * @param {Uint8Array|null} [options.key] - Unlocked DEK for `row.encryption_key_id`.
 * @param {Uint8Array|null} [options.localKey] - DPAPI-unwrapped local encryptor key.
 * @param {object|null} [options.chromeCrypto] - ChromeWindowsLoginCrypto fallback.
 * @returns {Promise<string>}
 */
export async function decryptPasswordValue(
  rawValue,
  { row = null, key = null, localKey = null, chromeCrypto = null } = {}
) {
  const bytes = toUint8Array(rawValue);
  if (!bytes.length) {
    return "";
  }

  if (startsWithV10(bytes) && chromeCrypto) {
    return chromeCrypto.decryptData(bytes);
  }

  const candidateKeys = [];
  if (key) {
    candidateKeys.push(key);
  }
  if (localKey) {
    candidateKeys.push(localKey);
  }

  const aadCandidates = [null];
  if (row) {
    aadCandidates.unshift(await computeYandexAAD(row));
  }

  const decoded = tryDecodeBase64Ascii(bytes);
  const payloads = decoded ? [decoded, bytes] : [bytes];

  let lastErr = null;
  for (const payload of payloads) {
    for (const k of candidateKeys) {
      const cryptoKey = await importAesGcmKey(k);
      for (const aad of aadCandidates) {
        try {
          const plain = await aesGcmDecrypt(cryptoKey, payload, aad);
          return gTextDecoder.decode(plain);
        } catch (err) {
          lastErr = err;
        }
      }
    }
  }

  if (chromeCrypto) {
    return chromeCrypto.decryptData(bytes);
  }
  throw lastErr || new Error("Unable to decrypt Yandex password entry");
}

function promptForYandexMasterPassword({ profileName, retry = false }) {
  const label = profileName ? ` (${profileName})` : "";
  const title = "Yandex Browser Master Password";
  const message = retry
    ? `Incorrect master password for Yandex Browser${label}. Enter your master password to import saved passwords, or cancel to skip them.`
    : `Your saved passwords in Yandex Browser${label} are protected by a master password. Enter it to import them, or cancel to skip passwords.`;
  const password = { value: "" };
  const ok = Services.prompt.promptPassword(
    null,
    title,
    message,
    password,
    null,
    { value: false }
  );
  return ok ? password.value : null;
}

async function getLoginColumns(dbPath, MigrationUtils) {
  const rows = await MigrationUtils.getRowsFromDBWithoutLocks(
    dbPath,
    "Yandex login columns",
    "PRAGMA table_info(logins)"
  );
  return new Set(rows.map(r => r.getResultByName("name")));
}

async function tryReadTable(dbPath, description, query, MigrationUtils) {
  try {
    return await MigrationUtils.getRowsFromDBWithoutLocks(
      dbPath,
      description,
      query
    );
  } catch {
    return [];
  }
}

export var YandexMigrationUtils = {
  LOGIN_DB_NAMES,
  parseProtobufFields,
  parseLocalEncryptorData,
  computeYandexAAD,
  extractLocalEncryptorKey,
  unwrapSealedKey,
  decryptPasswordValue,

  async getLoginDbPaths(profileFolder) {
    const paths = [];
    for (const name of LOGIN_DB_NAMES) {
      const path = PathUtils.join(profileFolder, name);
      if (await IOUtils.exists(path)) {
        paths.push(path);
      }
    }
    return paths;
  },

  async countLogins(dbPaths, MigrationUtils) {
    let total = 0;
    for (const path of dbPaths) {
      const rows = await tryReadTable(
        path,
        "Yandex passwords count",
        "SELECT COUNT(*) AS count FROM logins WHERE blacklisted_by_user = 0",
        MigrationUtils
      );
      if (rows.length) {
        total += rows[0].getResultByName("count");
      }
    }
    return total;
  },

  /**
   * Reads and decrypts logins from all provided `Ya Passman Data` SQLite DBs.
   * Always prompts for the Yandex Master Password when active sealed keys
   * cannot be unlocked automatically.
   *
   * @param {string[]} dbPaths
   * @param {object} options
   * @param {string} options.userDataPathSuffix
   * @param {string} [options.profileName]
   * @param {object} options.MigrationUtils
   * @param {object} options.ChromeMigrationUtils
   * @param {object} options.NetUtil
   * @returns {Promise<{ logins: object[], total: number, cancelled: boolean, failed: number }>}
   */
  async readAndDecryptLogins(
    dbPaths,
    { userDataPathSuffix, profileName, MigrationUtils, ChromeMigrationUtils, NetUtil }
  ) {
    const { ChromeWindowsLoginCrypto } = ChromeUtils.importESModule(
      "moz-src:///browser/components/migration/ChromeWindowsLoginCrypto.sys.mjs"
    );
    const chromeCrypto = new ChromeWindowsLoginCrypto(userDataPathSuffix);

    const logins = [];
    let total = 0;
    let failed = 0;
    let cancelled = false;
    let cachedMasterPassword = null;
    const fallbackCreationDate = new Date();

    try {
      for (const dbPath of dbPaths) {
        const columns = await getLoginColumns(dbPath, MigrationUtils);
        if (!columns.size) {
          continue;
        }
        const hasKeyId = columns.has("encryption_key_id");
        const selectKeyId = hasKeyId ? ", encryption_key_id" : "";
        const rows = await MigrationUtils.getRowsFromDBWithoutLocks(
          dbPath,
          "Yandex passwords",
          `SELECT origin_url, action_url, username_element, username_value,
                  password_element, password_value, signon_realm, scheme,
                  date_created, times_used${selectKeyId}
           FROM logins WHERE blacklisted_by_user = 0`
        );
        total += rows.length;
        if (!rows.length) {
          continue;
        }

        // Load DPAPI-wrapped local key from meta.local_encryptor_data if present.
        let localKey = null;
        const metaRows = await tryReadTable(
          dbPath,
          "Yandex passman meta",
          "SELECT value FROM meta WHERE key = 'local_encryptor_data'",
          MigrationUtils
        );
        if (metaRows.length) {
          try {
            localKey = await extractLocalEncryptorKey(
              metaRows[0].getResultByName("value"),
              chromeCrypto
            );
          } catch (err) {
            console.error("[zenith] Yandex local_encryptor_data decrypt failed:", err);
          }
        }

        // Load and unlock active_keys referenced by logins in this DB.
        const neededKeyIds = new Set();
        if (hasKeyId) {
          for (const row of rows) {
            const keyId = row.getResultByName("encryption_key_id");
            if (keyId) {
              neededKeyIds.add(keyId);
            }
          }
        }

        const unlockedKeys = new Map();
        if (neededKeyIds.size) {
          const activeRows = await tryReadTable(
            dbPath,
            "Yandex active keys",
            "SELECT key_id, sealed_key FROM active_keys",
            MigrationUtils
          );
          const lockedRows = [];

          for (const keyRow of activeRows) {
            const keyId = keyRow.getResultByName("key_id");
            if (!neededKeyIds.has(keyId)) {
              continue;
            }
            const sealedKey = keyRow.getResultByName("sealed_key");
            let unlocked = null;
            for (const autoSecret of [localKey, ""].filter(s => s !== null)) {
              try {
                unlocked = await unwrapSealedKey(sealedKey, autoSecret);
                break;
              } catch {}
            }
            if (unlocked) {
              unlockedKeys.set(keyId, unlocked);
            } else {
              lockedRows.push({ keyId, sealedKey });
            }
          }

          if (lockedRows.length) {
            let attempt = 0;
            while (lockedRows.length && attempt < MAX_MASTER_PASSWORD_ATTEMPTS) {
              const masterPassword =
                attempt === 0 && cachedMasterPassword !== null
                  ? cachedMasterPassword
                  : promptForYandexMasterPassword({
                      profileName,
                      retry: attempt > 0,
                    });
              if (masterPassword === null) {
                cancelled = true;
                break;
              }
              attempt++;

              let unlockedAny = false;
              for (let i = lockedRows.length - 1; i >= 0; i--) {
                const { keyId, sealedKey } = lockedRows[i];
                try {
                  const dek = await unwrapSealedKey(sealedKey, masterPassword);
                  unlockedKeys.set(keyId, dek);
                  lockedRows.splice(i, 1);
                  unlockedAny = true;
                } catch {}
              }
              if (unlockedAny) {
                cachedMasterPassword = masterPassword;
              } else {
                cachedMasterPassword = null;
              }
            }
          }
        }

        for (const row of rows) {
          try {
            const originSpec = row.getResultByName("origin_url");
            const originUri = NetUtil.newURI(originSpec);
            if (!VALID_SCHEMES.has(originUri.scheme)) {
              continue;
            }
            const keyId = hasKeyId
              ? row.getResultByName("encryption_key_id")
              : "";
            const rowData = {
              origin_url: originSpec,
              username_element: row.getResultByName("username_element"),
              username_value: row.getResultByName("username_value"),
              password_element: row.getResultByName("password_element"),
              signon_realm: row.getResultByName("signon_realm"),
              encryption_key_id: keyId || "",
            };
            const password = await decryptPasswordValue(
              row.getResultByName("password_value"),
              {
                row: rowData,
                key: keyId ? unlockedKeys.get(keyId) ?? null : null,
                localKey,
                chromeCrypto,
              }
            );

            const loginInfo = {
              username: rowData.username_value,
              password,
              origin: originUri.prePath,
              formActionOrigin: null,
              httpRealm: null,
              usernameElement: rowData.username_element,
              passwordElement: rowData.password_element,
              timeCreated: ChromeMigrationUtils.chromeTimeToDate(
                Number(row.getResultByName("date_created")),
                fallbackCreationDate
              ).getTime(),
              timesUsed: Number(row.getResultByName("times_used")) || 0,
            };

            const scheme = row.getResultByName("scheme");
            if (scheme === AUTH_TYPE.SCHEME_HTML) {
              const actionUrl = row.getResultByName("action_url");
              if (!actionUrl) {
                loginInfo.formActionOrigin = "";
              } else {
                const actionUri = NetUtil.newURI(actionUrl);
                if (!VALID_SCHEMES.has(actionUri.scheme)) {
                  continue;
                }
                loginInfo.formActionOrigin = actionUri.prePath;
              }
            } else if (
              scheme === AUTH_TYPE.SCHEME_BASIC ||
              scheme === AUTH_TYPE.SCHEME_DIGEST
            ) {
              loginInfo.httpRealm = rowData.signon_realm.substring(
                loginInfo.origin.length + 1
              );
            } else {
              throw new Error(`Unsupported Yandex login scheme: ${scheme}`);
            }

            logins.push(loginInfo);
          } catch (err) {
            failed++;
            console.error("[zenith] Yandex password row skipped:", err);
          }
        }
      }
    } finally {
      chromeCrypto.finalize();
    }

    return { logins, total, cancelled, failed };
  },
};

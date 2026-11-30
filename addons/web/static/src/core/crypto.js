export const CRYPTO_ALGO = "AES-GCM";

const decoder = new TextDecoder();
const encoder = new TextEncoder();

export class Crypto {
    /**
     * @param {string|CryptoKey} secret hex-encoded raw key, or an AES-GCM
     *  CryptoKey (e.g. a non-extractable offline data key)
     */
    constructor(secret) {
        this._cryptoKey = null;
        if (secret && typeof secret === "object") {
            // A CryptoKey (not checked with instanceof: keys may come from another realm)
            this._cryptoKey = secret;
            this._ready = Promise.resolve();
            return;
        }
        this._ready = window.crypto.subtle
            .importKey(
                "raw",
                new Uint8Array(secret.match(/../g).map((h) => parseInt(h, 16))).buffer,
                CRYPTO_ALGO,
                false,
                ["encrypt", "decrypt"]
            )
            .then((encryptedKey) => {
                this._cryptoKey = encryptedKey;
            });
    }

    /**
     * @param {any} value JSON-serializable value
     * @param {Object} [options]
     * @param {BufferSource} [options.additionalData] authenticated but not
     *  encrypted data; decryption fails unless the same data is given
     */
    async encrypt(value, { additionalData } = {}) {
        await this._ready;
        // The iv must never be reused with a given key.
        const iv = window.crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await window.crypto.subtle.encrypt(
            {
                name: CRYPTO_ALGO,
                iv,
                length: 64, // length of the counter in bits
                ...(additionalData && { additionalData }),
            },
            this._cryptoKey,
            encoder.encode(JSON.stringify(value)) // encoded Data
        );
        return { ciphertext, iv };
    }

    /**
     * @param {{ciphertext: BufferSource, iv: BufferSource}} encrypted
     * @param {Object} [options]
     * @param {BufferSource} [options.additionalData] must match the data given
     *  to encrypt()
     */
    async decrypt({ ciphertext, iv }, { additionalData } = {}) {
        await this._ready;
        const decrypted = await window.crypto.subtle.decrypt(
            {
                name: CRYPTO_ALGO,
                iv,
                length: 64,
                ...(additionalData && { additionalData }),
            },
            this._cryptoKey,
            ciphertext
        );
        return JSON.parse(decoder.decode(decrypted));
    }
}

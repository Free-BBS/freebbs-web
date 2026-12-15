// Only the sealed record is persisted. No WebAuthn secret or decryption key is stored.
(() => {
  const random = (size) => crypto.getRandomValues(new Uint8Array(size));
  const bytes = (value) => new TextEncoder().encode(value);
  const context = (owner) => bytes(JSON.stringify(['freebbs.learn.v1', location.origin, owner]));
  function record(owner, operation) {
    return new Promise((resolve, reject) => {
      if (!owner) throw new Error('Missing owner');
      const request = indexedDB.open('freebbs-learn-device-v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('records');
      request.onerror = request.onblocked = () => reject(new Error('Storage unavailable'));
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction('records', 'readwrite');
        const result = operation(transaction.objectStore('records'), owner);
        transaction.oncomplete = () => resolve(result.result);
        transaction.onabort = () => reject(new Error('Storage failed'));
        db.close();
      };
    });
  }

  async function derive(id, salt, first) {
    let secret = first;
    if (!secret) {
      const credential = await navigator.credentials.get({
        publicKey: {
          challenge: random(32),
          userVerification: 'required',
          timeout: 60000,
          allowCredentials: [{ type: 'public-key', id }],
          extensions: { prf: { eval: { first: salt } } },
        },
      });
      secret = credential?.getClientExtensionResults().prf?.results?.first;
    }
    if (!secret) throw new Error('Device unlock unavailable');
    try {
      return await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
    } finally {
      new Uint8Array(secret).fill(0);
    }
  }

  async function prepare(owner, username, password) {
    if (!owner || !username || !password) throw new Error('Missing input');
    const salt = random(32);
    const credential = await navigator.credentials.create({
      publicKey: {
        challenge: random(32),
        rp: { name: 'FREE-BBS 网络学堂' },
        user: { id: random(32), name: '网络学堂设备解锁', displayName: '网络学堂设备解锁' },
        pubKeyCredParams: [-7, -257].map((alg) => ({ type: 'public-key', alg })),
        authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
        timeout: 60000,
        extensions: { prf: { eval: { first: salt } } },
      },
    });
    const prf = credential?.getClientExtensionResults().prf;
    if (!prf?.enabled && !prf?.results?.first) throw new Error('Device unlock unavailable');
    const id = credential.rawId;
    const key = await derive(id, salt, prf.results?.first);
    const iv = random(12);
    const plain = bytes(JSON.stringify({ username, password }));
    try {
      const cipher = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: context(owner) },
        key,
        plain,
      );
      return { id, salt, iv, cipher };
    } finally {
      plain.fill(0);
    }
  }

  const read = (owner) => record(owner, (store, key) => store.get(key));
  async function unlock(owner) {
    const { id, salt, iv, cipher } = await read(owner);
    const key = await derive(id, salt);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: context(owner) },
        key,
        cipher,
      ),
    );
    try {
      return JSON.parse(new TextDecoder().decode(plain));
    } finally {
      plain.fill(0);
    }
  }

  window.LearnDevice = Object.freeze({
    supported: Boolean(
      window.isSecureContext &&
      window.PublicKeyCredential &&
      navigator.credentials &&
      window.indexedDB,
    ),
    has: async (owner) => Boolean(await read(owner)),
    prepare,
    save: (owner, sealed) => record(owner, (store, key) => store.put(sealed, key)),
    forget: (owner) => record(owner, (store, key) => store.delete(key)),
    unlock,
  });
})();

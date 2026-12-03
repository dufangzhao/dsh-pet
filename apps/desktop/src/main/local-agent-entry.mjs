import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// The launcher opens an IPC channel before the role loads the service or its dependencies.
// Losing that channel also shuts this instance down if the desktop exits unexpectedly.
if (typeof process.send !== 'function' || !process.connected) process.exit(1);
const start = new Promise((resolve) => {
  process.once('message', resolve);
  process.once('disconnect', () => resolve(null));
});
let stop;
const disconnected = new Promise((resolve) => (stop = resolve));
process.once('disconnect', stop);
const options = await start;
if (options && process.connected) {
  try {
    const { register } = await import('tsx/esm/api');
    register({ tsconfig: false });
    const { isCompanionRecordId, makeError } = await import('@pet/contracts');
    const { exactKeys, MAX_CIPHERTEXT_BYTES, SecretCipherUnavailable } =
      await import('@pet/host-kernel');
    const { createCompanionService } = await import('@pet/companion-service/src/service.ts');
    if (process.connected) {
      const {
        projectRoot,
        dataDirectory,
        builtinSkillsDir,
        userSkillsDir,
        magpieHandoffPath,
        magpieSettingsPath,
        token,
      } = options;
      const cipherRequests = new Map();
      const cipherRequest = (op, payload) => {
        if (!process.connected) return Promise.reject(new SecretCipherUnavailable());
        return new Promise((resolve, reject) => {
          const requestId = randomUUID();
          const finish = (value) => {
            cipherRequests.delete(requestId);
            clearTimeout(timeout);
            if (value === null) reject(new SecretCipherUnavailable());
            else resolve(value);
          };
          const timeout = setTimeout(() => finish(null), 30_000);
          cipherRequests.set(requestId, { op, finish });
          process.send({ type: 'secret-cipher-request', requestId, op, payload }, (error) => {
            if (error) finish(null);
          });
        });
      };
      const receiveCipher = (message) => {
        if (
          message?.type !== 'secret-cipher-result' ||
          !exactKeys(message, ['type', 'requestId', 'op', 'value']) ||
          !isCompanionRecordId(message.requestId)
        )
          return;
        const request = cipherRequests.get(message.requestId);
        if (!request || message.op !== request.op) return;
        const { value } = message;
        if (request.op === 'encrypt') {
          if (
            typeof value === 'string' &&
            value.length <= Math.ceil(MAX_CIPHERTEXT_BYTES / 3) * 4
          ) {
            const bytes = Buffer.from(value, 'base64');
            if (
              bytes.length > 0 &&
              bytes.length <= MAX_CIPHERTEXT_BYTES &&
              bytes.toString('base64') === value
            ) {
              request.finish(bytes);
              return;
            }
          }
        } else if (
          value &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          exactKeys(value, ['plaintext', 'shouldReEncrypt']) &&
          typeof value.plaintext === 'string' &&
          value.plaintext.length > 0 &&
          Buffer.byteLength(value.plaintext, 'utf8') <= MAX_CIPHERTEXT_BYTES &&
          typeof value.shouldReEncrypt === 'boolean'
        ) {
          request.finish(value);
          return;
        }
        request.finish(null);
      };
      const closeCipherRequests = () => {
        for (const { finish } of cipherRequests.values()) finish(null);
      };
      const secretCipher =
        options.secretCipher === true
          ? {
              async encrypt(plaintext) {
                if (
                  typeof plaintext !== 'string' ||
                  !plaintext ||
                  Buffer.byteLength(plaintext, 'utf8') > MAX_CIPHERTEXT_BYTES
                )
                  throw new SecretCipherUnavailable();
                return cipherRequest('encrypt', plaintext);
              },
              async decrypt(ciphertext) {
                if (
                  !(ciphertext instanceof Uint8Array) ||
                  !ciphertext.byteLength ||
                  ciphertext.byteLength > MAX_CIPHERTEXT_BYTES
                )
                  throw new SecretCipherUnavailable();
                return cipherRequest('decrypt', Buffer.from(ciphertext).toString('base64'));
              },
            }
          : undefined;
      process.on('message', receiveCipher);
      process.once('disconnect', closeCipherRequests);

      const avatarRequests = new Map();
      const unavailable = (code) => ({ ok: false, error: makeError(code, false) });
      const receiveAvatar = (message) => {
        if (message?.type === 'avatar-install-result')
          avatarRequests.get(message.requestId)?.(message.result);
      };
      const closeAvatarRequests = () => {
        for (const finish of avatarRequests.values()) finish(unavailable('unavailable'));
      };
      process.on('message', receiveAvatar);
      process.once('disconnect', closeAvatarRequests);
      const installAvatar = ({ packDir, activate }, signal) => {
        if (signal.aborted) return Promise.resolve(unavailable('cancelled'));
        if (!process.connected) return Promise.resolve(unavailable('unavailable'));
        return new Promise((resolve) => {
          const requestId = randomUUID();
          const finish = (result) => {
            if (!avatarRequests.delete(requestId)) return;
            clearTimeout(timeout);
            signal.removeEventListener('abort', abort);
            resolve(result);
          };
          const cancel = (code) => {
            finish(unavailable(code));
            if (process.connected)
              process.send({ type: 'avatar-install-cancel', requestId }, () => {});
          };
          const abort = () => cancel('cancelled');
          const timeout = setTimeout(() => cancel('timeout'), 30_000);
          avatarRequests.set(requestId, finish);
          signal.addEventListener('abort', abort, { once: true });
          process.send(
            { type: 'avatar-install-request', requestId, packDir, activate },
            (error) => {
              if (error) finish(unavailable('unavailable'));
            },
          );
        });
      };
      const owner = new DatabaseSync(path.join(dataDirectory, 'owner.sqlite'));
      try {
        // The old child may still be draining when the user relaunches after a desktop crash.
        // Keep the OS-backed SQLite write lock until service teardown finishes.
        owner.exec('BEGIN IMMEDIATE');
        const service = await createCompanionService({
          projectRoot,
          dataDirectory,
          builtinSkillsDir,
          userSkillsDir,
          installAvatar,
          secretCipher,
          magpieHandoffPath,
          magpieSettingsPath,
          desktopOwned: true,
          token,
          hostname: '127.0.0.1',
          port: 0,
        });
        try {
          if (process.connected) {
            process.send({ port: Number(new URL(service.url).port) }, (error) => {
              if (error) stop();
            });
            await disconnected;
          }
        } finally {
          await service.close();
        }
      } finally {
        process.off('message', receiveCipher);
        process.off('disconnect', closeCipherRequests);
        closeCipherRequests();
        process.off('message', receiveAvatar);
        process.off('disconnect', closeAvatarRequests);
        closeAvatarRequests();
        owner.close();
      }
    }
    process.exit(0);
  } catch (error) {
    // Report a typed reason without copying exception text, paths, or service credentials.
    if (process.connected) {
      const code = error?.errcode === 5 ? 'conflict' : (error?.error?.code ?? 'unavailable');
      await new Promise((resolve) => process.send({ code }, resolve));
    }
    process.exit(1);
  }
}

import path from 'node:path';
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
    const { createCompanionService } = await import('@pet/companion-service/src/service.ts');
    if (process.connected) {
      const { projectRoot, dataDirectory, magpieHandoffPath, magpieSettingsPath, token } = options;
      const owner = new DatabaseSync(path.join(dataDirectory, 'owner.sqlite'));
      try {
        // The old child may still be draining when the user relaunches after a desktop crash.
        // Keep the OS-backed SQLite write lock until service teardown finishes.
        owner.exec('BEGIN IMMEDIATE');
        const service = await createCompanionService({
          projectRoot,
          dataDirectory,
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

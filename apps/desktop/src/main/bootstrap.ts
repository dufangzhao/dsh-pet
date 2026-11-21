// Bootstrap file that sets command-line switches before any other imports
// This must be the entry point to ensure --no-sandbox is applied before
// Electron initializes the sandbox.

import { app } from 'electron';

// Disable sandbox on Windows to work around Electron 45 + Windows 10/11 compatibility issue
// https://github.com/electron/electron/issues/44046
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('no-sandbox');
}

// Now import and run the main application logic
import './index.js';

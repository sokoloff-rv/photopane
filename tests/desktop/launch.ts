import { execFile, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { promisify } from 'node:util';

/** What the Windows desktop tests that start PhotoPane share: a port for WebView2's debugging, and stopping the app. */

const run = promisify(execFile);

export async function localPort() {
  const server = createServer();
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(err => {
        if (err) reject(err);
        else if (!address || typeof address === 'string') reject(new Error('Could not allocate a WebView2 port'));
        else resolve(address.port);
      });
    });
  });
}

export async function stopApp(app: ChildProcess, closed: Promise<void>) {
  if (app.pid && app.exitCode === null && app.signalCode === null) {
    // Stop the copy launched by this test and its WebView2 processes before removing the profile.
    try {
      await run('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { timeout: 5000 });
    } catch (err) {
      if (app.exitCode === null && app.signalCode === null) {
        if (app.kill()) await closed;
        throw err;
      }
    }
  }
  await closed;
}

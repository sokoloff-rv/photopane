import './styles.css';
import { createApp } from './app';
import { initTooltips } from './ui/tooltip';
import { initCursors } from './ui/cursors';

initCursors();
initTooltips();
const app = createApp(document.getElementById('app')!);
if (import.meta.env.DEV) (window as any).__pp = app;
// Test access (window.__photopane, see testhooks.ts): only in builds made with VITE_TEST_HOOKS=1. The condition is
// a constant at build time, so a production build has neither this import nor the module.
if (import.meta.env.VITE_TEST_HOOKS === '1') void import('./testhooks').then(m => m.installTestHooks(app));

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import { KEY } from './hooks/useRemoteKeys';
import './tv.css';

// ── BACK key: History API approach (webOS recommended) ───────────────────
// webOS triggers 'popstate' when BACK is pressed (History API mode).
// We push an initial state, then re-push on each popstate to prevent
// system exit. We also dispatch a synthetic keydown(461) so useRemoteKeys
// handlers fire normally.
history.pushState(null, '');
window.addEventListener('popstate', () => {
  history.pushState(null, ''); // re-push → prevents system exit dialog
  dispatchBackKey();
});

/** keydown(461) synthétique, pour que les handlers useRemoteKeys traitent BACK. */
function dispatchBackKey() {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true });
  // Chromium 53 (webOS 4.x) ignore keyCode/which passés au constructeur : ils
  // restent à 0 et aucun handler ne reconnaît BACK. On les force sur l'instance.
  Object.defineProperty(e, 'keyCode', { get: () => KEY.BACK });
  Object.defineProperty(e, 'which', { get: () => KEY.BACK });
  document.dispatchEvent(e);
}

// Fallback: also block raw keydown for older webOS versions that send keyCode directly
document.addEventListener('keydown', (e) => {
  if (e.keyCode === 461 || e.keyCode === 10009) e.preventDefault();
}, true);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 5 * 60 * 1000 },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);

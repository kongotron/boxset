import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/bricolage-grotesque/standard.css';
import './styles.css';
import App from './App';

async function start() {
  // Dev-only canned API. The condition is a build-time constant, so production builds drop the import.
  if (import.meta.env.DEV && import.meta.env.VITE_MOCK) await import('./mocks');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
void start();

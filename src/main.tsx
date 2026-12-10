import { createRoot } from 'react-dom/client';
import { isTauriRuntime, setBackendApi } from './lib/api';
import App from './App';

async function start() {
  if (!isTauriRuntime()) {
    const { createMockBackend } = await import('./lib/mockBackend');
    setBackendApi(createMockBackend());
  }
  createRoot(document.getElementById('root')!).render(<App />);
}
void start();

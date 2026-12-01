import { StrictMode, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { SpacetimeDBProvider } from 'spacetimedb/react';
import { DbConnection } from './module_bindings';
import { GameProvider } from './game/GameContext';
import { Toaster } from './components/ui/sonner';
import { TooltipProvider } from './components/ui/tooltip';
import App from './App';
import './index.css';

const HOST = import.meta.env.VITE_SPACETIMEDB_HOST ?? 'ws://localhost:3000';
const DB_NAME = import.meta.env.VITE_SPACETIMEDB_DB_NAME ?? 'isekai-dev';
const PARAMS = new URLSearchParams(location.search);
const SEAT = PARAMS.get('sess') ?? PARAMS.get('seat') ?? '1';
const TOKEN_KEY = `${HOST}/${DB_NAME}/auth_token/${SEAT}`;

function Root() {
  const connectionBuilder = useMemo(
    () =>
      DbConnection.builder()
        .withUri(HOST)
        .withDatabaseName(DB_NAME)
        .withToken(localStorage.getItem(TOKEN_KEY) ?? undefined)
        .withAutomaticReconnect()
        .onConnect((_conn, _identity, token) => localStorage.setItem(TOKEN_KEY, token))
        .onAutomaticReconnect((_conn, _identity, token) => localStorage.setItem(TOKEN_KEY, token)),
    []
  );
  return (
    <SpacetimeDBProvider connectionBuilder={connectionBuilder}>
      <GameProvider>
        <TooltipProvider>
          <App />
          <Toaster position="top-right" richColors={false} visibleToasts={6} />
        </TooltipProvider>
      </GameProvider>
    </SpacetimeDBProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>
);

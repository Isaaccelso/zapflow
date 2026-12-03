import React from 'react';
import ReactDOM from 'react-dom/client';
import * as Sentry from '@sentry/react';
import App from './App';
// Fontes servidas pelo próprio ZapFlow (sem Google Fonts): funciona offline e não manda o IP de quem usa para terceiros.
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import '@fontsource/ibm-plex-mono/700.css';
import './styles.css';

Sentry.init({
  dsn: 'https://d8b2ffa6b79943508ebe253977e1d3da@rustrak.isaaccelso.com.br/1',
});

ReactDOM.createRoot(document.getElementById('root')!, {
  onUncaughtError: Sentry.reactErrorHandler(),
  onCaughtError: Sentry.reactErrorHandler(),
  onRecoverableError: Sentry.reactErrorHandler(),
}).render(
  <React.StrictMode>
    <Sentry.ErrorBoundary
      fallback={<main role="alert">O ZapFlow encontrou um erro inesperado. Atualize a página para tentar novamente.</main>}
    >
      <App />
    </Sentry.ErrorBoundary>
  </React.StrictMode>
);

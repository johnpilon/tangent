import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { display, Receiver } from './components/ProjectionLink';
import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-500.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow/latin-700.css';
import '@fontsource/barlow-condensed/latin-500.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import './index.css';
import { registerOfflineWorker } from './lib/app-shell';
import { dismissSplash } from './lib/splash';
import clothPng from './assets/tables/brunswick-cloth.png';
import railsPng from './assets/tables/brunswick-rails.png';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {display ? <Receiver /> : <App />}
  </StrictMode>
);

dismissSplash([clothPng, railsPng]);
if (!display && !new URLSearchParams(location.search).has('remote')) registerOfflineWorker();

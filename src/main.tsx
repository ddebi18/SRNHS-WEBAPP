import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// Recover from stale chunks after a new deployment: reload once, then stop.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  const key = 'chunk-reloaded';
  if (!sessionStorage.getItem(key)) {
    sessionStorage.setItem(key, '1');
    window.location.reload();
  }
});

// Allow a future reload after the page has loaded successfully for a while.
window.addEventListener('load', () => {
  window.setTimeout(() => sessionStorage.removeItem('chunk-reloaded'), 10000);
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

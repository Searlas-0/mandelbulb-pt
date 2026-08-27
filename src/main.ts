import './styles.css';

const app = document.querySelector<HTMLDivElement>('#app');

if (!app) {
  throw new Error('Application root was not found.');
}

app.innerHTML = `
  <main class="shell" aria-live="polite">
    <div class="brand-mark" aria-hidden="true"></div>
    <p class="eyebrow">WebGPU mathematical exhibit</p>
    <h1>Mandelbulb</h1>
    <p class="subtitle">From iteration to distance fields to light.</p>
    <div class="loading-line"><span></span></div>
    <p class="status">Preparing the renderer…</p>
  </main>
`;


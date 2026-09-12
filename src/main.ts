import './styles.css';
import { ExhibitApplication } from './exhibit/application';

if (new URLSearchParams(location.search).get('view') === 'teaching') {
  const root = document.getElementById('app')!;
  root.textContent = 'Connecting to the explorer… Open this screen from the explorer toolbar.';
  window.opener?.postMessage({ type: 'teaching-ready' }, location.origin);
} else {
  const application = new ExhibitApplication(document.getElementById('app')!);
  void application.start();
}
